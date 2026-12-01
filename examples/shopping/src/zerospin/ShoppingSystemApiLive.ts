import { SecretKey } from '@zerospin/core/services/SecretKey';
import { getSystemApi } from '@zerospin/core/utils/getSystemApi/getSystemApi';
import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';

import { ShoppingSystemApi } from './ShoppingSystemApi';

export const ShoppingSystemApiLive = Layer.succeed(
  ShoppingSystemApi,
  Effect.gen(function* () {
    const { env } = yield* Effect.promise(() => import('cloudflare:workers'));
    const {
      ZEROSPIN_SYSTEM_URL: systemUrl,
      ZEROSPIN_SECRET_KEY: zerospinSecretKey,
    } = env;
    if (!systemUrl || !zerospinSecretKey) {
      return yield* sdk.makeZerospinError({
        code: 'shopping-system-api-not-configured',
        message:
          'Set ZEROSPIN_SYSTEM_URL and ZEROSPIN_SECRET_KEY on the Shopping backend worker.',
      });
    }
    const endpoint = yield* Effect.try({
      try: () => new URL(systemUrl),
      catch: () =>
        sdk.makeZerospinError({
          code: 'shopping-system-api-url-invalid',
          message: 'ZEROSPIN_SYSTEM_URL must be an HTTP or HTTPS URL.',
        }),
    });
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') {
      return yield* sdk.makeZerospinError({
        code: 'shopping-system-api-url-invalid',
        message: 'ZEROSPIN_SYSTEM_URL must be an HTTP or HTTPS URL.',
      });
    }
    return yield* getSystemApi().pipe(
      Effect.provideService(sdk.ZerospinApiUrl, systemUrl),
      Effect.provideService(SecretKey, Redacted.make(zerospinSecretKey)),
    );
  }),
);
