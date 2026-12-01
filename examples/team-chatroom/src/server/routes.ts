import { createRouter } from '@remix-run/fetch-router';
import {
  mediaLibraryStorage,
  MediaLibraryStorage,
} from '@zerospin/media-library/server';
import * as ManagedRuntime from 'effect/ManagedRuntime';

import { routes } from '../routes.ts';

import { getTeamAttachment, uploadPersonalAsset } from './attachments.ts';

async function openLocalBucket() {
  const { localMediaLibraryStorage } =
    await import('@zerospin/media-library/local');
  const runtime = ManagedRuntime.make(
    localMediaLibraryStorage({
      bucketBinding: 'PUBLIC_FILES',
      bucketName: 'team-chatroom-public-files',
      persistTo: '.wrangler/public-files',
    }),
  );
  import.meta.hot?.dispose(() => runtime.dispose());
  return mediaLibraryStorage(await runtime.runPromise(MediaLibraryStorage));
}
let localStorage: ReturnType<typeof openLocalBucket> | undefined;
async function environment() {
  if (
    typeof navigator !== 'undefined' &&
    navigator.userAgent === 'Cloudflare-Workers'
  ) {
    const { env } = await import('cloudflare:workers');
    return { bindings: env, storage: mediaLibraryStorage(env) };
  }
  const bindings = process.env;
  if (import.meta.env.DEV) {
    // A streaming GET keeps reading after its HTTP action returns.
    localStorage ??= openLocalBucket().catch(error => {
      localStorage = undefined;
      throw error;
    });
    return { bindings, storage: await localStorage };
  }
  return { bindings, storage: mediaLibraryStorage(bindings) };
}
const router = createRouter();
router.map(routes, {
  actions: {
    teamAttachment: async ({ request, params }) =>
      getTeamAttachment(request, params, await environment()),
    personalUpload: async ({ request }) =>
      uploadPersonalAsset(request, await environment()),
  },
});
export function handleMediaRequest(request: Request) {
  try {
    decodeURI(new URL(request.url).pathname);
  } catch (cause) {
    if (cause instanceof URIError) {
      return new Response(null, {
        status: 404,
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }
    throw cause;
  }
  return router.fetch(request);
}
