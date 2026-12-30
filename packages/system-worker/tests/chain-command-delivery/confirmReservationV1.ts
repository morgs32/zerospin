import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const confirmReservation = makeContract({
  definition: defineServiceContract('confirmReservation'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    expiresAt: primitives.integer(),
  },
  result: Schema.NumberFromString.check(Schema.isInt()),
  failures: {
    refused: ContractError.schema({
      code: 'reservation-confirm-refused',
      extra: Schema.Struct({
        expiresAt: Schema.NumberFromString.check(Schema.isInt()),
      }),
    }),
  },
  models: { reservation: { model: reservationV1, fields: ['expiresAt'] } },
  operations: {
    create: reservationV1.operations.create,
    update: reservationV1.operations.update,
  },
  program: Effect.fn(function* ({ db, operations, payload, failures }) {
    if (payload.expiresAt === -2) {
      return yield* failures.refused.make({
        message: 'Reservation could not be confirmed',
        extra: { expiresAt: payload.expiresAt },
      });
    }
    const resourceId = payload.reservationId;
    const existing = yield* db.findFirst(reservationV1, {
      where: { id: resourceId },
    });
    const attributes = { expiresAt: payload.expiresAt };
    if (existing) yield* operations.update({ resourceId, attributes });
    else yield* operations.create({ resourceId, attributes });
    return payload.expiresAt;
  }),
});
