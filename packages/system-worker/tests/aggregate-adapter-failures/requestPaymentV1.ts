import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { paymentRequest } from './paymentRequestDefinitionV1.ts';

export const requestPayment = makeContract({
  definition: defineAggregateContract('requestPayment'),
  version: 1,
  payload: paymentRequest.payload,
  operations: {
    requestPayment: paymentRequest.externalOperation,
    reserve: makeCommandOperation({
      destination: { service: reservationService, version: 2 },
      contract: createReservationV1,
    }),
  },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.requestPayment({ payload });
    yield* operations.reserve({
      payload: { reservationId: 'rsv_pinned_payment', expiresAt: 60_000 },
    });
  }),
});
