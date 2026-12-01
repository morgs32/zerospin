import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';

export interface IMediaBucket {
  put(
    key: string,
    bytes: ArrayBuffer,
    options: {
      onlyIf: Headers;
      sha256: string;
      httpMetadata: { contentType: string };
    },
  ): Promise<object | null>;
  get(key: string): Promise<{
    readonly body: ReadableStream<Uint8Array>;
    readonly size: number;
    readonly httpMetadata?: { contentType?: string };
    arrayBuffer(): Promise<ArrayBuffer>;
  } | null>;
}

export class MediaLibraryStorage extends Context.Service<
  MediaLibraryStorage,
  object
>()('@zerospin/media-library/Storage') {}

export function mediaLibraryStorage(env: object) {
  return Layer.succeed(MediaLibraryStorage, env);
}

function isMediaBucket(binding: unknown): binding is IMediaBucket {
  return (
    typeof binding === 'object' &&
    binding !== null &&
    'put' in binding &&
    typeof binding.put === 'function' &&
    'get' in binding &&
    typeof binding.get === 'function'
  );
}

export function requireBucket(env: object, binding: string) {
  const bucket: unknown = Reflect.get(env, binding);
  if (!isMediaBucket(bucket)) {
    throw new Error(`Missing Media Library bucket ${binding}`);
  }
  return bucket;
}
