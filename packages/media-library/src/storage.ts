import { AwsClient } from 'aws4fetch';
import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';

interface IMediaMetadata {
  readonly httpMetadata?: { contentType?: string };
  readonly customMetadata?: Record<string, string>;
}

export interface IMediaBucket {
  put(
    key: string,
    bytes: ArrayBuffer,
    options: {
      onlyIf: Headers;
      httpMetadata: { contentType: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<object | null>;
  head(key: string): Promise<IMediaMetadata | null>;
  get(key: string): Promise<
    | (IMediaMetadata & {
        readonly body: ReadableStream<Uint8Array>;
        arrayBuffer(): Promise<ArrayBuffer>;
      })
    | null
  >;
  delete(key: string): Promise<void>;
}

export class MediaLibraryStorage extends Context.Service<
  MediaLibraryStorage,
  object
>()('MediaLibraryStorage') {}
export const mediaLibraryStorage = (env: object) =>
  Layer.succeed(MediaLibraryStorage, env);

function isMediaBucket(binding: unknown): binding is IMediaBucket {
  return (
    typeof binding === 'object' &&
    binding !== null &&
    ['put', 'get', 'head', 'delete'].every(
      method => typeof Reflect.get(binding, method) === 'function',
    )
  );
}

export function requireBucket(env: object, binding: string): IMediaBucket {
  const native: unknown = Reflect.get(env, binding);
  if (isMediaBucket(native)) return native;
  const config = (key: string): string => {
    const value: unknown = Reflect.get(env, key);
    if (typeof value !== 'string' || !value) {
      throw new Error('Missing R2 configuration ' + key);
    }
    return value;
  };
  const endpoint = new URL(config('R2_ENDPOINT'));
  const bucket = config('R2_BUCKET');
  const client = new AwsClient({
    accessKeyId: config('R2_ACCESS_KEY_ID'),
    secretAccessKey: config('R2_SECRET_ACCESS_KEY'),
    region: 'auto',
    service: 's3',
    retries: 0,
  });
  const request = async (method: string, key: string, init?: RequestInit) => {
    const url = new URL(
      '/' +
        encodeURIComponent(bucket) +
        '/' +
        key.split('/').map(encodeURIComponent).join('/'),
      endpoint,
    );
    return client.fetch(url, { ...init, method, redirect: 'error' });
  };
  const check = (res: Response) => {
    if (!res.ok) throw new Error('R2 returned HTTP ' + res.status);
    return {
      httpMetadata: {
        contentType: res.headers.get('content-type') ?? undefined,
      },
      customMetadata: { source: res.headers.get('x-amz-meta-source') ?? '' },
    };
  };
  return {
    async put(key, bytes, options) {
      const headers = new Headers(options.onlyIf);
      headers.set('content-type', options.httpMetadata.contentType);
      if (options.customMetadata?.source) {
        headers.set('x-amz-meta-source', options.customMetadata.source);
      }
      const res = await request('PUT', key, { body: bytes, headers });
      if (res.status === 412) return null;
      return check(res);
    },
    async head(key) {
      const res = await request('HEAD', key);
      return res.status === 404 ? null : check(res);
    },
    async get(key) {
      const res = await request('GET', key);
      if (res.status === 404) return null;
      const metadata = check(res);
      if (!res.body) throw new Error('Missing R2 response body');
      return {
        ...metadata,
        body: res.body,
        arrayBuffer: () => res.arrayBuffer(),
      };
    },
    async delete(key) {
      check(await request('DELETE', key));
    },
  };
}
