import * as sdk from '@zerospin/sdk';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { cart } from '../../aggregates/user/models/cart/cart';

import { promotionReservation } from './models/promotionReservation/promotionReservation';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import {
  halfOffPromotion,
  promotionReservationStatus,
} from './promotionPolicy';

export const releasePromotion = sdk.makeContract({
  definition: sdk.defineServiceContract('releasePromotion'),
  version: 1,
  payload: {
    userId: sdk.primitives.text(),
    cartId: sdk.modelId({ model: cart }),
    promotion: sdk.primitives.enum({ values: [halfOffPromotion] }),
    reservationId: sdk.modelId({ model: promotionReservation }),
  },
  failures: {
    conflict: sdk.ContractError.schema({ code: 'promotion-conflict' }),
  },
  models: {
    promotionReservation: {
      model: promotionReservationV1,
      fields: ['userId', 'cartId', 'promotion', 'expiresAt', 'status'],
    },
  },
  operations: { updateReservation: promotionReservationV1.operations.update },
  program: Effect.fn('releasePromotion.program')(function* ({
    failures,
    payload: { reservationId, userId, cartId, promotion },
    db,
    operations,
  }) {
    const row = yield* db.findFirst(promotionReservationV1, {
      where: { id: { eq: reservationId } },
    });
    if (!row) return;
    if (
      row.userId !== userId ||
      row.cartId !== cartId ||
      row.promotion !== promotion
    ) {
      return yield* failures.conflict.make({
        message: 'Reservation identity conflicts.',
      });
    }
    if (row.status === 'committed' || row.status === 'redeemed') {
      return yield* failures.conflict.make({
        message: 'A committed or redeemed reservation cannot be released.',
      });
    }
    const now = yield* Clock.currentTimeMillis;
    if (promotionReservationStatus(row, now) === 'reserved') {
      yield* operations.updateReservation({
        resourceId: row.id,
        attributes: { status: 'released' },
      });
    }
  }),
});
