import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { completeAggregateReservation } from './completeAggregateReservationV1.ts';

export const dispatchWithContinuation = makeContract({
  definition: defineAggregateContract('dispatchWithContinuation'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  operations: {
    reserve: makeCommandOperation({
      destination: { service: reservationService, version: 2 },
      contract: createReservationV1,
      onSuccess: {
        contract: completeAggregateReservation,
        payload: Effect.fn('completeAggregateReservation.payload')(function* ({
          payload,
        }) {
          if (payload.reservationId === 'rsv_throw_in_mapper') {
            throw new Error('Aggregate command mapper failed');
          }
          return { reservationId: payload.reservationId };
        }),
      },
    }),
  },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.reserve({
      payload: { reservationId: payload.reservationId, expiresAt: 60000 },
    });
  }),
});
