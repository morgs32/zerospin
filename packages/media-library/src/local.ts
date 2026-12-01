import { resolve } from 'node:path';

import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

import { MediaLibraryStorage } from './storage.js';

export function localMediaLibraryStorage(options: {
  bucketName: string;
  bucketBinding: string;
  persistTo: string;
}) {
  return Layer.effect(
    MediaLibraryStorage,
    Effect.gen(function* () {
      const local = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new Miniflare(
              convertV4MiniflareOptions({
                modules: true,
                script: 'export default {}',
                resourcePersistencePath: resolve(options.persistTo, 'v3'),
                r2Buckets: { [options.bucketBinding]: options.bucketName },
              }),
            ),
        ),
        runtime => Effect.promise(() => runtime.dispose()),
      );
      const bucket = yield* Effect.tryPromise(() =>
        local.getR2Bucket(options.bucketBinding),
      );
      return { [options.bucketBinding]: bucket };
    }),
  );
}
