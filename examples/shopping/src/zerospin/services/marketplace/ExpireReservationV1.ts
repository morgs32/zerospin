import * as sdk from '@zerospin/sdk';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { promotionReservation } from './models/promotionReservation/promotionReservation';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { reservationExpiry } from './promotionPolicy';

export const expireReservationV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('expireReservation'),
  version: 1,
  payload: {
    resourceId: sdk.modelId({ model: promotionReservation }),
    dueAt: sdk.primitives.integer(),
  },
  failures: {
    notReleasable: sdk.ContractError.schema({
      code: 'promotion-reservation-not-releasable',
    }),
  },
  models: {
    promotionReservation: {
      model: promotionReservationV1,
      fields: ['status', 'expiresAt'],
    },
  },
  operations: { updateReservation: promotionReservationV1.operations.update },
  program: Effect.fn('expireReservationV1.program')(function* ({
    payload,
    db,
    failures,
    operations,
  }) {
    const reservation = yield* db.findFirst(promotionReservationV1, {
      where: { id: { eq: payload.resourceId } },
    });
    const now = yield* Clock.currentTimeMillis;
    if (
      !reservation ||
      reservationExpiry(reservation) !== payload.dueAt ||
      payload.dueAt > now
    ) {
      return yield* failures.notReleasable.make({
        message:
          'The uncommitted reservation must be due at its expected expiry.',
      });
    }
    yield* operations.updateReservation({
      resourceId: reservation.id,
      attributes: { status: 'expired' },
    });
  }),
});
