import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const bookClerkReservationV1 = makeContract({
  definition: defineServiceContract('bookClerkReservation'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    holdMillis: primitives.integer(),
  },
  operations: { create: reservationV1.operations.create },
  program: ({ payload, operations }) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      yield* operations.create({
        resourceId: payload.reservationId,
        attributes: { expiresAt: now + payload.holdMillis },
      });
    }),
});
