import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

export const reserve = makeContract({
  definition: defineServiceContract('reserve'),
  version: 1,
  payload: {},
  models: { reservation: { model: reservation, fields: ['expiresAt'] } },
  operations: { create: reservation.operations.create },
  program: ({ db, operations }) =>
    Effect.gen(function* () {
      if (yield* db.findFirst(reservation)) return;
      yield* operations.create({
        resourceId: 'rsv_one',
        attributes: { expiresAt: 500 },
      });
    }),
});
