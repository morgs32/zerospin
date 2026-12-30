import * as sdk from '@zerospin/sdk';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { cart } from '../../aggregates/user/models/cart/cart';

import { promotionReservation } from './models/promotionReservation/promotionReservation';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import {
  halfOffPromotion,
  promotionCapacity,
  promotionDuration,
  promotionReservationStatus,
  reservationStatuses,
} from './promotionPolicy';

export const reservePromotion = sdk.makeContract({
  definition: sdk.defineServiceContract('reservePromotion'),
  version: 1,
  payload: {
    userId: sdk.primitives.text(),
    cartId: sdk.modelId({ model: cart }),
    promotion: sdk.primitives.enum({ values: [halfOffPromotion] }),
    reservationId: sdk.modelId({ model: promotionReservation }),
  },
  result: Schema.Struct({
    reservationId: promotionReservationV1.table.codec.fields.id,
    status: Schema.Literals(reservationStatuses),
    expiresAt: Schema.NullOr(Schema.Int),
  }),
  failures: {
    conflict: sdk.ContractError.schema({ code: 'promotion-conflict' }),
  },
  models: {
    promotionReservation: {
      model: promotionReservationV1,
      fields: ['userId', 'cartId', 'promotion', 'expiresAt', 'status'],
    },
  },
  operations: { createReservation: promotionReservationV1.operations.create },
  program: Effect.fn('reservePromotion.program')(function* ({
    failures,
    payload: { reservationId, userId, cartId, promotion },
    db,
    operations,
  }) {
    const now = yield* Clock.currentTimeMillis;
    const existing = yield* db.findFirst(promotionReservationV1, {
      where: { id: { eq: reservationId } },
    });
    if (existing) {
      if (
        existing.userId !== userId ||
        existing.cartId !== cartId ||
        existing.promotion !== promotion
      ) {
        return yield* failures.conflict.make({
          message: 'Reservation identity conflicts.',
        });
      }
      return {
        reservationId,
        status: promotionReservationStatus(existing, now),
        expiresAt: existing.expiresAt,
      } as const;
    }

    // Both reads use the same Marketplace transaction and execution time.
    const committedUses = yield* db.findMany(promotionReservationV1, {
      where: {
        promotion: { eq: promotion },
        status: { in: ['committed', 'redeemed'] },
      },
      columns: { userId: true, cartId: true, status: true },
    });
    const liveHolds = yield* db.findMany(promotionReservationV1, {
      where: {
        promotion: { eq: promotion },
        status: { eq: 'reserved' },
        expiresAt: { gt: now },
      },
      columns: { userId: true, cartId: true, status: true },
    });
    const used = [...committedUses, ...liveHolds];
    const alreadyHeld = used.some(
      row =>
        row.userId === userId &&
        row.cartId === cartId &&
        row.status !== 'redeemed',
    );
    const status =
      !alreadyHeld && used.length < promotionCapacity ? 'reserved' : 'denied';
    const expiresAt = status === 'reserved' ? now + promotionDuration : null;
    yield* operations.createReservation({
      resourceId: reservationId,
      attributes: { userId, cartId, promotion, expiresAt, status },
    });
    return { reservationId, status, expiresAt } as const;
  }),
});
