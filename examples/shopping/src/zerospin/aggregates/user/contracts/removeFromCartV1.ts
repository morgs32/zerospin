import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { cartItem } from '../models/cartItem/cartItem';
import { cartItemV1 } from '../models/cartItem/CartItemV1';

export const removeFromCartV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('removeFromCart'),
  version: 1,
  payload: { id: sdk.modelId({ model: cartItem }) },
  models: { cartItem: { model: cartItemV1, fields: [] } },
  operations: { deleteCartItem: cartItemV1.operations.delete },
  failures: {
    unavailable: sdk.ContractError.schema({ code: 'cart-item-unavailable' }),
  },
  program: Effect.fn('removeFromCartV1.program')(function* ({
    payload,
    db,
    failures,
    operations,
  }) {
    const item = yield* db.findFirst(cartItemV1, {
      where: { id: { eq: payload.id } },
    });
    if (!item) {
      return yield* failures.unavailable.make({
        message: 'Cart item not found.',
      });
    }
    yield* operations.deleteCartItem({ resourceId: item.id });
  }),
});
