import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { createReservationV2 } from './createReservationV2.ts';

export const createReservationV3 = upgradeContract({
  from: createReservationV2,
  version: 3,
  payload: { expiresAt: primitives.integer() },
  up: ({ payload }) => ({
    ...payload,
    expiresAt: Number(payload.expiresAt) + 5,
  }),
  down: ({ payload }) => ({
    ...payload,
    expiresAt: String(payload.expiresAt - 5),
  }),
  program: Effect.fn(function* ({ payload, operations, failures }) {
    const expiresAt = payload.expiresAt;
    if (expiresAt === -2) {
      return yield* failures.refused.make({
        message: 'Destination refused reservation',
      });
    }
    yield* operations.createReservation({
      resourceId: payload.reservationId,
      attributes: { expiresAt },
    });
  }),
});
