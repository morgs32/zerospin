import * as Effect from 'effect/Effect';

import { MediaLibraryStorage, requireBucket } from './storage.js';
import { MediaInputError } from './upload.js';

export { readUpload, MediaInputError } from './upload.js';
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

interface IOriginal {
  userId: string;
  assetId: string;
}
interface ITeamAttachment {
  teamId: string;
  attachmentId: string;
}

function objectKey(prefix: string, ...ids: string[]) {
  if (ids.some(id => !id || id === '.' || id === '..')) return null;
  try {
    const key = [prefix, ...ids.map(encodeURIComponent)].join('/');
    return key.length <= 1024 ? key : null;
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}
function originalKey({ userId, assetId }: IOriginal) {
  return objectKey('originals', userId, assetId);
}
function teamKey({ teamId, attachmentId }: ITeamAttachment) {
  return objectKey('teams', teamId, attachmentId);
}

export function makeMediaLibrary(config: IMediaLibraryConfig) {
  if (!Number.isSafeInteger(config.maxBytes) || config.maxBytes <= 0) {
    throw new Error('Media Library maxBytes must be a positive integer');
  }
  const withBucket = <A>(
    fn: (bucket: ReturnType<typeof requireBucket>) => Promise<A>,
  ) =>
    Effect.flatMap(MediaLibraryStorage, env =>
      Effect.tryPromise({
        try: () => fn(requireBucket(env, config.bucketBinding)),
        catch: asError,
      }),
    );
  return {
    maxBytes: config.maxBytes,
    storeOriginal(source: IOriginal, file: File) {
      return withBucket(async bucket => {
        const key = originalKey(source);
        if (!key) {
          throw new MediaInputError('Invalid original file identity', 400);
        }
        const bytes = await readValidatedFile(file, config);
        const created = await bucket.put(key, bytes, {
          onlyIf: new Headers({ 'If-None-Match': '*' }),
          httpMetadata: { contentType: file.type },
        });
        if (!created) {
          const existing = await bucket.get(key);
          if (
            !existing ||
            existing.httpMetadata?.contentType !== file.type ||
            (await digest(await existing.arrayBuffer())) !==
              (await digest(bytes))
          ) {
            throw new MediaInputError('Conflicting original file', 409);
          }
        }
        return source.assetId;
      });
    },
    copyToTeam(
      source: IOriginal,
      destination: ITeamAttachment,
      ownsOriginal: () => Promise<boolean>,
    ) {
      return withBucket(async bucket => {
        const origin = originalKey(source);
        const key = teamKey(destination);
        if (!origin || !key) return 'failed' as const;
        const storedCopyStatus = async () => {
          const object = await bucket.head(key);
          if (!object) return undefined;
          return object.customMetadata?.source === origin
            ? ('ready' as const)
            : ('failed' as const);
        };
        const existing = await storedCopyStatus();
        if (existing) return existing;
        const original = (await ownsOriginal())
          ? await bucket.get(origin)
          : null;
        if (!original) return (await storedCopyStatus()) ?? ('failed' as const);
        const created = await bucket.put(key, await original.arrayBuffer(), {
          onlyIf: new Headers({ 'If-None-Match': '*' }),
          httpMetadata: {
            contentType:
              original.httpMetadata?.contentType ?? 'application/octet-stream',
          },
          customMetadata: { source: origin },
        });
        if (created) return 'ready' as const;
        const winner = await storedCopyStatus();
        if (!winner) {
          throw new Error(
            'Conditional Team copy has no observable destination',
          );
        }
        return winner;
      });
    },
    deleteOriginal(source: IOriginal) {
      return withBucket(bucket => {
        const key = originalKey(source);
        if (!key) {
          throw new MediaInputError('Invalid original file identity', 400);
        }
        return bucket.delete(key);
      });
    },
    teamFile(destination: ITeamAttachment) {
      return withBucket(async bucket => {
        const key = teamKey(destination);
        const object = key ? await bucket.get(key) : null;
        const headers = new Headers({
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': config.cacheControl ?? 'private, no-store',
        });
        if (!object) return new Response(null, { status: 404, headers });
        headers.set(
          'Content-Type',
          object.httpMetadata?.contentType ?? 'application/octet-stream',
        );
        return new Response(object.body, { headers });
      });
    },
  };
}
