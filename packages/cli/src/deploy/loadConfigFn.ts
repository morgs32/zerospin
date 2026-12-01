import type { ISystemConfig } from '@zerospin/core/system/types';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import { config as loadEnv } from 'dotenv';
import * as Effect from 'effect/Effect';
import type * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';

import { loadZerospinConfigFn } from './loadZerospinConfigFn.js';

export type ILoadConfigResults = {
  zerospinSecretKey: string;
  zerospinSystemUrl: string;
  config: ISystemConfig;
};

export const loadConfigFn = Effect.fn('loadConfigFn')(function* (
  cwd: string = process.cwd(),
): Effect.fn.Return<
  ILoadConfigResults,
  IAnyError,
  FileSystem.FileSystem | Path.Path
> {
  const path = yield* Path.Path;
  const envPath = path.join(cwd, '.env');
  const envLocalPath = path.join(cwd, '.env.local');
  yield* Effect.sync(() => {
    loadEnv({ path: envLocalPath });
    loadEnv({ path: envPath });
  });

  const zerospinSecretKey = process.env['ZEROSPIN_SECRET_KEY'];
  if (!zerospinSecretKey) {
    return yield* Effect.fail(
      makeZerospinError({
        code: 'deploy-missing-env',
        message: 'Missing ZEROSPIN_SECRET_KEY env var.',
      }),
    );
  }
  const zerospinSystemUrl =
    process.env['ZEROSPIN_SYSTEM_URL']?.trim() ||
    process.env['VITE_ZEROSPIN_SYSTEM_URL']?.trim() ||
    process.env['NEXT_PUBLIC_ZEROSPIN_SYSTEM_URL']?.trim();
  if (!zerospinSystemUrl) {
    return yield* makeZerospinError({
      code: 'deploy-missing-env',
      message: 'Set ZEROSPIN_SYSTEM_URL to the running System before seeding.',
    });
  }

  const config = yield* loadZerospinConfigFn(cwd);

  const results: ILoadConfigResults = {
    zerospinSecretKey,
    zerospinSystemUrl,
    config,
  };

  return results;
});
