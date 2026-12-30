import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { marketplaceService } from '../../../services/marketplace/marketplaceService';
import { releasePromotion } from '../../../services/marketplace/ReleasePromotionV1';
import { cart } from '../models/cart/cart';
import { cartV1 } from '../models/cart/CartV1';

export const removePromotionV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('removePromotion'),
  version: 1,
  payload: { cartId: sdk.modelId({ model: cart }) },
  models: { cart: { model: cartV1, fields: ['promotion'] } },
  operations: {
    updateCart: cartV1.operations.update,
    releasePromotion: sdk.makeCommandOperation({
      destination: { service: marketplaceService, version: 1 },
      contract: releasePromotion,
    }),
  },
  failures: {
    unavailable: sdk.ContractError.schema({
      code: 'promotion-selection-unavailable',
    }),
  },
  result: Schema.Null,
  program: Effect.fn('removePromotionV1.program')(function* ({
    payload: { cartId },
    aggregateId,
    db,
    failures,
    operations,
  }) {
    const cart = yield* db.findFirst(cartV1, { where: { id: { eq: cartId } } });
    if (!cart?.promotion) {
      return yield* failures.unavailable.make({
        message: 'The cart has no promotion to remove.',
      });
    }
    yield* operations.updateCart({
      resourceId: cartId,
      attributes: {
        promotion: null,
        lastRemovedReservationId: cart.promotion.reservationId,
      },
    });
    yield* operations.releasePromotion({
      payload: { ...cart.promotion, cartId, userId: aggregateId },
    });
    return null;
  }),
});
