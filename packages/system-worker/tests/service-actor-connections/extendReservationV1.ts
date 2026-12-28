import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const extendReservationV1 = makeContract({
  definition: defineServiceContract('extendReservation'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    expiresAt: primitives.integer(),
  },
  failures: { late: ContractError.schema({ code: 'reservation-too-late' }) },
  operations: { updateReservation: reservationV1.operations.update },
  program: Effect.fn(function* ({ payload, operations, failures }) {
    if (payload.expiresAt > 5) {
      return yield* failures.late.make({
        message: 'Reservation exceeds the booking window',
      });
    }
    yield* operations.updateReservation({
      resourceId: payload.reservationId,
      attributes: { expiresAt: payload.expiresAt },
    });
  }),
});
