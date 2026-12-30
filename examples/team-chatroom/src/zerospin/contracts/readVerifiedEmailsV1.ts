import { makeExternalContract } from '@zerospin/sdk/server';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { VerifiedEmailProvider } from '../verifiedEmailProvider.ts';

import { applyVerifiedEmailsV1 } from './applyVerifiedEmailsV1.ts';
import { readVerifiedEmailsDefinitionV1 } from './readVerifiedEmailsDefinitionV1.ts';

export const readVerifiedEmailsV1 = makeExternalContract({
  definition: readVerifiedEmailsDefinitionV1,
  serviceApis: {},
  request: ({ payload }) =>
    Effect.gen(function* () {
      const provider = yield* VerifiedEmailProvider;
      const observedAt = yield* Clock.currentTimeMillis;
      return { observedAt, emails: yield* provider.read(payload.userId) };
    }),
  onSuccess: {
    contract: applyVerifiedEmailsV1,
    payload: ({ payload, response }) => ({
      ...payload,
      observation: response,
    }),
  },
  onFailure: {
    contract: applyVerifiedEmailsV1,
    payload: ({ payload }) => ({ ...payload, observation: null }),
  },
});
