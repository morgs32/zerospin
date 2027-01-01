import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const removeReservationV1 = makeContract({
  definition: defineServiceContract('removeReservation'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  operations: { remove: reservationV1.operations.delete },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.remove({ resourceId: payload.reservationId });
  }),
});
