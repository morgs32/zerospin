import { SecretKey } from '@zerospin/core/services/SecretKey';
import { getSystemApi } from '@zerospin/core/utils/getSystemApi/getSystemApi';
import { makeQueryDbVersion, prefixId, ZerospinApiUrl } from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import { SignJWT, importPKCS8 } from 'jose';

import { assetsV1 } from './assets/assetsV1';
import { assetV1 } from './assets/AssetV1';
import { avatarId, avatarV1 } from './avatarV1';
import { userAggregateV2 } from './userAggregateV2';
import { avatarDemoAggregateId as aggregateId, userId } from './userId';
import { userV1 } from './userV1';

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
type ISystemApi = Effect.Success<ReturnType<typeof getSystemApi>>;
const owner = { aggregateName: 'user', aggregateVersion: 2, aggregateId };
const userDb = makeQueryDbVersion({
  models: { user: userV1, avatar: avatarV1 },
});
const assetsDb = makeQueryDbVersion({ models: { asset: assetV1 } });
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
  const api = await Effect.runPromise(
    getSystemApi().pipe(
      Effect.provideService(ZerospinApiUrl, env.USERNAME_SYSTEM_URL),
      Effect.provideService(SecretKey, Redacted.make('sk_dev')),
    ),
  );
  if (request.method === 'GET') return readAvatar(api, env, id);
  if (request.method === 'PUT') return uploadAvatar(request, api, env, id);
  return new Response(null, { status: 405 });
}
async function readAvatar(
  api: ISystemApi,
  env: IAvatarEnvironment,
  id: `ast_${string}`,
) {
  const avatar = await Effect.runPromise(
    api.executeAggregateQuery({
      ...owner,
      query: userDb.query.avatar.findFirst({
        where: { id: { eq: avatarId } },
      }),
    }),
  );
  if (avatar?.assetId !== id) return new Response(null, { status: 404 });
  const asset = await Effect.runPromise(
    api.executeServiceQuery({
      serviceName: 'assets',
      serviceVersion: 1,
      query: assetsDb.query.asset.findFirst({ where: { id: { eq: id } } }),
    }),
  );
  if (!asset?.ready || asset.ownerAggregateId !== aggregateId)
    return new Response(null, { status: 404 });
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
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType))
    return new Response('Choose a PNG, JPEG or WebP photo.', { status: 415 });
  const length = Number(request.headers.get('Content-Length'));
  if (!Number.isInteger(length) || length < 1 || length > maxBytes)
    return new Response('Choose a photo up to 5 MiB.', { status: 413 });
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength !== length)
    return new Response('Incomplete photo.', { status: 400 });
  const signature = hex(bytes.slice(0, 12));
  const matches =
    contentType === 'image/png'
      ? signature.startsWith('89504e470d0a1a0a')
      : contentType === 'image/jpeg'
        ? signature.startsWith('ffd8ff')
        : signature.startsWith('52494646') && signature.endsWith('57454250');
  if (!matches)
    return new Response('File contents do not match the photo type.', {
      status: 415,
    });
  const user = await Effect.runPromise(
    api.executeAggregateQuery({
      ...owner,
      query: userDb.query.user.findFirst({ where: { id: { eq: userId } } }),
    }),
  );
  if (!user)
    return new Response('Open the username session first.', { status: 404 });
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = hex(digest);
  const objectKey = 'avatars/' + id;
  const reservation = await Effect.runPromise(
    api.executeServiceCommand(assetsV1, {
      contractName: 'reserveAsset',
      payload: {
        assetId: id,
        ownerAggregateId: aggregateId,
        objectKey,
        size: length,
        contentType,
        sha256,
      },
    }),
  );
  if (reservation.result._tag === 'Failure')
    return new Response(reservation.result.failure.message, { status: 409 });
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
    )
      return new Response('Stored photo conflicts with this upload.', {
        status: 409,
      });
  }
  const ready = await Effect.runPromise(
    api.executeServiceCommand(assetsV1, {
      contractName: 'markAssetReady',
      payload: { assetId: id },
    }),
  );
  if (ready.result._tag === 'Failure')
    return new Response(ready.result.failure.message, { status: 503 });
  const selected = await Effect.runPromise(
    api.executeSystemAggregateCommand(userAggregateV2, {
      aggregateId,
      contractName: 'setAvatar',
      payload: { assetId: id },
    }),
  );
  if (selected.result._tag === 'Failure')
    return new Response(selected.result.failure.message, { status: 503 });
  return new Response(null, { status: 204 });
}

export default { fetch: handle };
