import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';

export const createReservationV2 = upgradeContract({
  from: createReservationV1,
  version: 2,
  payload: { expiresAt: primitives.text() },
  up: ({ payload }) => ({ ...payload, expiresAt: String(payload.expiresAt) }),
  down: ({ payload }) => ({ ...payload, expiresAt: Number(payload.expiresAt) }),
  program: Effect.fn(function* ({ payload, operations, failures }) {
    const expiresAt = Number(payload.expiresAt);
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
