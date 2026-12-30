import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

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
  program: Effect.fn(function* ({ payload, failures }) {
    if (payload.expiresAt === -2) {
      return yield* failures.refused.make({
        message: 'Reservation could not be confirmed',
        extra: { expiresAt: payload.expiresAt },
      });
    }
    return payload.expiresAt;
  }),
});
