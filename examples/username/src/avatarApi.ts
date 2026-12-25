import { prefixId } from '@zerospin/sdk/browser';
import { makeSystemApi, type ISystemApi } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import { importPKCS8, SignJWT } from 'jose';

import { assetsV1 } from './assets/assetsV1';
import { assetV1 } from './assets/AssetV1';
import { userAggregateV2 } from './userAggregateV2';
import { avatarDemoAggregateId as aggregateId, userId } from './userId';

interface IObjectMetadata {
  size: number;
  httpMetadata?: { contentType?: string };
  checksums: { sha256?: ArrayBuffer };
}
export interface IAvatarEnvironment {
  USERNAME_SYSTEM_URL: string;
  AVATAR_SIGNING_KEY?: string;
  AVATARS: {
    put(
      key: string,
      bytes: ArrayBuffer,
      options: {
        onlyIf: Headers;
        sha256: ArrayBuffer;
        httpMetadata: { contentType: string };
      },
    ): Promise<IObjectMetadata | null>;
    head(key: string): Promise<IObjectMetadata | null>;
    get(key: string): Promise<{ body: ReadableStream } | null>;
  };
}
const maxBytes = 5 * 1024 * 1024;
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), value =>
    value.toString(16).padStart(2, '0'),
  ).join('');

async function handle(request: Request, env: IAvatarEnvironment) {
  const path = new URL(request.url).pathname;
  if (path === '/avatar/session' && request.method === 'POST') {
    if (!env.AVATAR_SIGNING_KEY) return new Response(null, { status: 503 });
    const key = await importPKCS8(env.AVATAR_SIGNING_KEY, 'ES256');
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer('username-storybook')
      .setAudience('avatar-story')
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(key);
    return Response.json(
      { token },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const suffix =
    /^\/avatar\/ast_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(
      path,
    )?.[1];
  if (!suffix) return new Response(null, { status: 404 });
  const id = prefixId(assetV1, suffix);
  const api = makeSystemApi({
    url: env.USERNAME_SYSTEM_URL,
    secretKey: 'sk_dev',
  });
  if (request.method === 'GET') return readAvatar(api, env, id);
  if (request.method === 'PUT') return uploadAvatar(request, api, env, id);
  return new Response(null, { status: 405 });
}
function callApi<A>(operation: Effect.Effect<A, { code: string }>) {
  return Effect.runPromise(
    operation.pipe(
      Effect.catch(error =>
        Effect.succeed(
          new Response(
            error.code === 'command-admission-uncertain'
              ? 'Command status is unknown. Check the current avatar before trying again.'
              : 'The avatar service is unavailable.',
            { status: 503 },
          ),
        ),
      ),
    ),
  );
}

async function readAvatar(
  api: ISystemApi,
  env: IAvatarEnvironment,
  id: `ast_${string}`,
) {
  const user = api.getAggregateApi(userAggregateV2, aggregateId);
  const avatar = await callApi(user.queries.currentAvatar({}));
  if (avatar instanceof Response) return avatar;
  if (avatar._tag === 'Failure') return new Response(null, { status: 503 });
  if (avatar.success !== id) return new Response(null, { status: 404 });
  const assets = api.getServiceApi(assetsV1);
  const result = await callApi(assets.queries.findAsset({ assetId: id }));
  if (result instanceof Response) return result;
  if (result._tag === 'Failure') return new Response(null, { status: 503 });
  const asset = result.success;
  if (!asset?.ready || asset.ownerAggregateId !== aggregateId) {
    return new Response(null, { status: 404 });
  }
  const object = await env.AVATARS.get(asset.objectKey);
  return object
    ? new Response(object.body, {
        headers: {
          'Content-Type': asset.contentType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    : new Response(null, { status: 404 });
}
async function uploadAvatar(
  request: Request,
  api: ISystemApi,
  env: IAvatarEnvironment,
  id: `ast_${string}`,
) {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
    return new Response('Choose a PNG, JPEG or WebP photo.', { status: 415 });
  }
  const length = Number(request.headers.get('Content-Length'));
  if (!Number.isInteger(length) || length < 1 || length > maxBytes) {
    return new Response('Choose a photo up to 5 MiB.', { status: 413 });
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength !== length) {
    return new Response('Incomplete photo.', { status: 400 });
  }
  const signature = hex(bytes.slice(0, 12));
  const matches =
    contentType === 'image/png'
      ? signature.startsWith('89504e470d0a1a0a')
      : contentType === 'image/jpeg'
        ? signature.startsWith('ffd8ff')
        : signature.startsWith('52494646') && signature.endsWith('57454250');
  if (!matches) {
    return new Response('File contents do not match the photo type.', {
      status: 415,
    });
  }
  const user = api.getAggregateApi(userAggregateV2, aggregateId);
  const exists = await callApi(user.queries.userExists({}));
  if (exists instanceof Response) return exists;
  if (exists._tag === 'Failure') return new Response(null, { status: 503 });
  if (!exists.success) {
    return new Response('Open the username session first.', { status: 404 });
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = hex(digest);
  const objectKey = 'avatars/' + id;
  const assets = api.getServiceApi(assetsV1).actors.system();
  const reservation = await callApi(
    assets.reserveAsset({
      assetId: id,
      ownerAggregateId: aggregateId,
      objectKey,
      size: length,
      contentType,
      sha256,
    }),
  );
  if (reservation instanceof Response) return reservation;
  if (reservation.result._tag === 'Failure') {
    return new Response(reservation.result.failure.message, { status: 409 });
  }
  const written = await env.AVATARS.put(objectKey, bytes, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    sha256: digest,
    httpMetadata: { contentType },
  });
  if (!written) {
    const stored = await env.AVATARS.head(objectKey);
    if (
      stored?.size !== length ||
      stored.httpMetadata?.contentType !== contentType ||
      !stored.checksums.sha256 ||
      hex(stored.checksums.sha256) !== sha256
    ) {
      return new Response('Stored photo conflicts with this upload.', {
        status: 409,
      });
    }
  }
  const ready = await callApi(assets.markAssetReady({ assetId: id }));
  if (ready instanceof Response) return ready;
  if (ready.result._tag === 'Failure') {
    return new Response(ready.result.failure.message, { status: 503 });
  }
  const selected = await callApi(
    user.actors.system().setAvatar({ assetId: id }),
  );
  if (selected instanceof Response) return selected;
  if (selected.result._tag === 'Failure') {
    return new Response(selected.result.failure.message, { status: 503 });
  }
  return new Response(null, { status: 204 });
}

export default { fetch: handle };
