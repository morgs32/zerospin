import { makeAggregate } from '@zerospin/sdk/server';

import { addReleaseCartItemV1 } from '../../src/zerospin/aggregates/user/contracts/addReleaseCartItemV1.ts';
import { cartV1 } from '../../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { cartItemV1 } from '../../src/zerospin/aggregates/user/models/cartItem/CartItemV1.ts';
import { userAggregate } from '../../src/zerospin/aggregates/user/userAggregate.ts';

import { cartObserverV1 } from './cartObserverV1.ts';

export const userV1 = makeAggregate({
  definition: userAggregate,
  version: 1,
  models: { cart: cartV1, cartItem: cartItemV1 },
  contracts: { addReleaseCartItem: addReleaseCartItemV1 },
  actors: { cartObserver: cartObserverV1 },
});
