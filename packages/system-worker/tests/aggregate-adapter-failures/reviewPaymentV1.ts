import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { stableOlderRelease } from './checkoutV1.ts';

export const reviewPayment = makeContract({
  definition: defineAggregateContract('reviewPayment'),
  version: 1,
  payload: {
    paymentId: stableOlderRelease.contracts.recordPayment.payload.paymentId,
    reason: primitives.text(),
  },
  program: () => Effect.void,
});
