import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { marketplaceService } from '../../../services/marketplace/marketplaceService';
import { promotionReservation } from '../../../services/marketplace/models/promotionReservation/promotionReservation';
import { halfOffPromotion } from '../../../services/marketplace/promotionPolicy';
import { reservePromotion } from '../../../services/marketplace/ReservePromotionV1';
import { cart } from '../models/cart/cart';
import { cartV1 } from '../models/cart/CartV1';
import { cartItemV1 } from '../models/cartItem/CartItemV1';

export const applyPromotionV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('applyPromotion'),
  version: 1,
  payload: {
    cartId: sdk.modelId({ model: cart }),
    promotion: sdk.primitives.enum({ values: [halfOffPromotion] }),
    reservationId: sdk.modelId({ model: promotionReservation }),
  },
  models: {
    cart: { model: cartV1, fields: ['promotion'] },
    cartItem: { model: cartItemV1, fields: ['cartId'] },
  },
  operations: {
    updateCart: cartV1.operations.update,
    reservePromotion: sdk.makeCommandOperation({
      destination: { service: marketplaceService, version: 1 },
      contract: reservePromotion,
    }),
  },
  failures: {
    unavailable: sdk.ContractError.schema({
      code: 'promotion-cart-unavailable',
    }),
    selected: sdk.ContractError.schema({ code: 'promotion-already-selected' }),
  },
  result: Schema.Null,
  program: Effect.fn('applyPromotionV1.program')(function* ({
    payload,
    aggregateId,
    db,
    failures,
    operations,
  }) {
    const { cartId, promotion, reservationId } = payload;
    const cart = yield* db.findFirst(cartV1, { where: { id: { eq: cartId } } });
    const item = yield* db.findFirst(cartItemV1, {
      where: { cartId: { eq: cartId } },
    });
    if (!cart || !item) {
      return yield* failures.unavailable.make({
        message: 'Apply a promotion to a nonempty cart.',
      });
    }
    if (cart.promotion !== null) {
      return yield* failures.selected.make({
        message: 'Remove the selected promotion before applying again.',
      });
    }
    yield* operations.updateCart({
      resourceId: cartId,
      attributes: {
        promotion: { promotion, reservationId },
        lastRemovedReservationId: null,
      },
    });
    yield* operations.reservePromotion({
      payload: { ...payload, userId: aggregateId },
    });
    return null;
  }),
});
