import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { completeAggregateReservation } from './completeAggregateReservationV1.ts';

export const dispatchWithContinuation = makeContract({
  definition: defineAggregateContract('dispatchWithContinuation'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  failures: {
    refused: ContractError.schema({ code: 'dispatch-guard-refused' }),
  },
  guard: ({ payload, failures }) =>
    payload.reservationId === 'rsv_guard'
      ? failures.refused.make({ message: 'Dispatch refused' })
      : Effect.void,
  operations: {
    reserve: makeCommandOperation({
      destination: { service: reservationService, version: 2 },
      contract: createReservationV1,
      continuation: completeAggregateReservation,
    }),
  },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.reserve({
      payload: { reservationId: payload.reservationId, expiresAt: 60000 },
    });
  }),
});
