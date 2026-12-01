import type { IServiceDefinition } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import * as Effect from 'effect/Effect';

import { MediaLibraryStorage, requireBucket } from './storage.js';
import { MediaInputError, readUpload } from './upload.js';

export { mediaLibraryStorage, MediaLibraryStorage } from './storage.js';

interface IMediaLibraryConfig {
  bucketBinding: string;
  maxBytes: number;
  acceptedContentTypes: readonly (
    | 'image/png'
    | 'image/jpeg'
    | 'image/webp'
    | 'text/plain'
  )[];
  cacheControl?: string;
}

function matchesContentType(contentType: string, bytes: ArrayBuffer): boolean {
  const data = new Uint8Array(bytes);
  const startsWith = (signature: number[], offset = 0) =>
    signature.every((byte, index) => data[index + offset] === byte);
  switch (contentType) {
    case 'image/png':
      return startsWith([137, 80, 78, 71, 13, 10, 26, 10]);
    case 'image/jpeg':
      return startsWith([255, 216, 255]);
    case 'image/webp':
      return startsWith([82, 73, 70, 70]) && startsWith([87, 69, 66, 80], 8);
    case 'text/plain':
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return !data.some(
          byte => (byte < 32 && ![9, 10, 13].includes(byte)) || byte === 127,
        );
      } catch {
        return false;
      }
    default:
      return false;
  }
}

async function readValidatedFile(file: File, config: IMediaLibraryConfig) {
  if (file.size > config.maxBytes) {
    throw new MediaInputError('File exceeds the release size limit', 413);
  }
  if (!config.acceptedContentTypes.some(type => type === file.type)) {
    throw new MediaInputError('Unsupported content type', 415);
  }
  const bytes = await file.arrayBuffer();
  if (!matchesContentType(file.type, bytes)) {
    throw new MediaInputError('Bytes do not match the content type', 415);
  }
  return bytes;
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

async function digest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export function makeMediaLibraryV1<const NAME extends string>(
  definition: IServiceDefinition<NAME>,
  config: IMediaLibraryConfig,
) {
  if (!Number.isSafeInteger(config.maxBytes) || config.maxBytes <= 0) {
    throw new Error('Media Library maxBytes must be a positive integer');
  }
  const release = makeServiceRelease(definition, { version: 1, models: {} });

  function store({
    file,
    assetId = crypto.randomUUID(),
  }: {
    file: File;
    assetId?: string;
  }) {
    return Effect.gen(function* () {
      const env = yield* MediaLibraryStorage;
      return yield* Effect.tryPromise({
        try: async () => {
          if (
            !assetId ||
            assetId === '.' ||
            assetId === '..' ||
            /[/\\]/u.test(assetId)
          ) {
            throw new MediaInputError('Invalid asset ID', 400);
          }
          const bytes = await readValidatedFile(file, config);
          const bucket = requireBucket(env, config.bucketBinding);
          const sha256 = await digest(bytes);
          const created = await bucket.put(assetId, bytes, {
            onlyIf: new Headers({ 'If-None-Match': '*' }),
            httpMetadata: { contentType: file.type },
            sha256,
          });
          if (created) return assetId;
          const existing = await bucket.get(assetId);
          if (
            existing?.size === file.size &&
            (await digest(await existing.arrayBuffer())) === sha256
          ) {
            return assetId;
          }
          throw new MediaInputError(
            `Conflicting bytes for asset ${assetId}`,
            409,
          );
        },
        catch: asError,
      });
    });
  }

  function file(assetId: string) {
    return Effect.gen(function* () {
      const env = yield* MediaLibraryStorage;
      return yield* Effect.tryPromise({
        try: async () => {
          const object = await requireBucket(env, config.bucketBinding).get(
            assetId,
          );
          const headers = new Headers({ 'X-Content-Type-Options': 'nosniff' });
          if (config.cacheControl) {
            headers.set('Cache-Control', config.cacheControl);
          }
          if (!object) return new Response(null, { status: 404, headers });
          headers.set(
            'Content-Type',
            object.httpMetadata?.contentType ?? 'application/octet-stream',
          );
          return new Response(object.body, { headers });
        },
        catch: asError,
      });
    });
  }

  function upload(request: Request) {
    return Effect.gen(function* () {
      const file = yield* Effect.tryPromise({
        try: () => readUpload(request, config.maxBytes),
        catch: asError,
      });
      const assetId = yield* store({ file });
      return Response.json({ assetId }, { status: 201 });
    }).pipe(
      Effect.catch(error =>
        error instanceof MediaInputError
          ? Effect.succeed(
              new Response(error.message, { status: error.status }),
            )
          : Effect.fail(error),
      ),
    );
  }

  return Object.assign(release, { store, file, upload });
}
