import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { prefixId } from '@zerospin/core/models/prefixId';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../../declarations/models/reservationV1.ts';

import { reservationObservationV1 } from './reservationObservationV1.ts';

export const definition = defineServiceContract('recordReservation');
export const recordReservationV1 = makeContract({
  definition,
  version: 1,
  payload: {},
  models: { reservation: { model: reservationV1, fields: ['expiresAt'] } },
  operations: { record: reservationObservationV1.operations.create },
  program: Effect.fn('recordReservation')(function* ({ db, operations }) {
    const reservation = yield* db.findFirst(reservationV1);
    if (!reservation) return;
    yield* operations.record({
      resourceId: prefixId(reservationObservationV1, reservation.id),
      attributes: {
        reservationId: reservation.id,
        expiresAt: reservation.expiresAt,
      },
    });
  }),
});
