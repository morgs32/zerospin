import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import * as Effect from 'effect/Effect';

import { extendReservationV1 } from './extendReservationV1.ts';

export const extendReservationV2 = upgradeContract({
  from: extendReservationV1,
  version: 2,
  up: ({ payload }) => Effect.succeed(payload),
  down: ({ payload }) => Effect.succeed(payload),
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.updateReservation({
      resourceId: payload.reservationId,
      attributes: { expiresAt: payload.expiresAt },
    });
  }),
});
