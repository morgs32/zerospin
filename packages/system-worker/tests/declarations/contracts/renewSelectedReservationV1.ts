import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

import { reservationV1 as reservation } from '../models/reservationV1.ts';

export const renewSelectedReservationV1 = makeContract({
  definition: defineServiceContract('renewSelectedReservation'),
  version: 1,
  payload: {},
  models: {
    reservation: {
      model: reservation,
      fields: ['createdAt', 'updatedAt', 'expiresAt'],
    },
  },
  operations: { renew: reservation.operations.update },
  program: Effect.fn(function* ({ db, operations }) {
    const selected = yield* db.findFirst(reservation);
    if (!selected) return;
    yield* operations.renew({
      resourceId: selected.id,
      attributes: { expiresAt: selected.expiresAt + 1 },
    });
  }),
});
