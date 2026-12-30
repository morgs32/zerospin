import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../models/reservationV1.ts';

import { recordReservationWorkDefinitionV1 } from './recordReservationWorkDefinitionV1.ts';

export const recordReservationObservationV1 = makeContinuation({
  definition: defineServiceContract('recordReservationObservation'),
  version: 1,
  continues: recordReservationWorkDefinitionV1,
  models: { reservation: { model: reservationV1, fields: ['expiresAt'] } },
  operations: { expire: reservationV1.operations.update },
  program: Effect.fn(function* ({ payload, outcome, db, operations }) {
    if (outcome._tag !== 'Failure') return;
    const reservation = yield* db.findFirst(reservationV1, {
      where: { id: { eq: payload.reservationId } },
    });
    if (reservation) {
      yield* operations.expire({
        resourceId: reservation.id,
        attributes: { expiresAt: 0 },
      });
    }
  }),
});
