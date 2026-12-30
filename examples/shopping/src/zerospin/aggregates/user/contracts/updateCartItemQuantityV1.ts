import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { cartItem } from '../models/cartItem/cartItem';
import { cartItemV1 } from '../models/cartItem/CartItemV1';

export const updateCartItemQuantityV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('updateCartItemQuantity'),
  version: 1,
  payload: {
    cartItemId: sdk.modelId({ model: cartItem }),
    quantity: sdk.primitives.integer(),
  },
  models: { cartItem: { model: cartItemV1, fields: [] } },
  operations: { updateCartItem: cartItemV1.operations.update },
  failures: {
    unavailable: sdk.ContractError.schema({ code: 'cart-item-unavailable' }),
    invalidQuantity: sdk.ContractError.schema({
      code: 'cart-quantity-invalid',
    }),
  },
  program: Effect.fn('updateCartItemQuantityV1.program')(function* ({
    payload,
    db,
    failures,
    operations,
  }) {
    const item = yield* db.findFirst(cartItemV1, {
      where: { id: { eq: payload.cartItemId } },
    });
    if (!item) {
      return yield* failures.unavailable.make({
        message: 'Cart item not found.',
      });
    }
    if (!Number.isSafeInteger(payload.quantity) || payload.quantity <= 0) {
      return yield* failures.invalidQuantity.make({
        message: 'Cart quantities must be positive supported integers.',
      });
    }
    yield* operations.updateCartItem({
      resourceId: item.id,
      attributes: { quantity: payload.quantity },
    });
  }),
});
