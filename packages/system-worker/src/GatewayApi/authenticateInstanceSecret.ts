import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';

import { checkSecretApiKey } from './getSystemApi/checkSecretApiKey/checkSecretApiKey.js';

export const authenticateInstanceSecret = Effect.fn(
  'GatewayApi.authenticateInstanceSecret',
)(function* (apiKey: string) {
  yield* checkSecretApiKey({
    apiKey,
    policy: {
      environment: env.ZEROSPIN_ENVIRONMENT,
      secretKey: env.ZEROSPIN_SECRET_KEY,
      publishableKey: env.ZEROSPIN_PUBLISHABLE_KEY,
    },
  });
  return getInstanceSystemId();
});
