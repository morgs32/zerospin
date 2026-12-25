import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

import { paymentRequest } from './paymentRequestDefinitionV1.ts';

export const requestPayment = makeContract({
  definition: defineAggregateContract('requestPayment'),
  version: 1,
  payload: paymentRequest.payload,
  operations: { requestPayment: paymentRequest.externalOperation },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.requestPayment({ payload });
  }),
});
