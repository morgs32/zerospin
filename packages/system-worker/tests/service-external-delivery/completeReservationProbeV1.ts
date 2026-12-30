import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { probeReservationWorkDefinitionV1 } from './probeReservationWorkDefinitionV1.ts';

export const completeReservationProbe = makeContinuation({
  definition: defineServiceContract('completeReservationProbe'),
  version: 1,
  continues: probeReservationWorkDefinitionV1,
  models: { reservation: { model: reservationV1, fields: ['expiresAt'] } },
  operations: {
    create: reservationV1.operations.create,
    update: reservationV1.operations.update,
  },
  program: Effect.fn(function* ({ db, payload, operations, outcome }) {
    const { reservationId } = payload;
    const current = yield* db.findFirst(reservationV1, {
      where: { id: { eq: reservationId } },
    });
    const expiresAt =
      outcome._tag === 'Success' ? (current?.expiresAt ?? 0) + 1 : 0;
    if (current) {
      yield* operations.update({
        resourceId: reservationId,
        attributes: { expiresAt },
      });
    } else {
      yield* operations.create({
        resourceId: reservationId,
        attributes: { expiresAt },
      });
    }
  }),
});
