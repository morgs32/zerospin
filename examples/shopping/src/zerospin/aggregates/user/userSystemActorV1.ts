import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { addReleaseCartItemV1 } from './contracts/addReleaseCartItemV1';
import { addToCartV1 } from './contracts/addToCartV1';
import { cartV1 } from './models/cart/CartV1';
import { cartItemV1 } from './models/cartItem/CartItemV1';
import { cartSubmissionV1 } from './models/cartSubmission/CartSubmissionV1';

const db = sdk.makeQueryDbVersion({
  models: {
    cart: cartV1,
    cartItem: cartItemV1,
    cartSubmission: cartSubmissionV1,
  },
});
export const userSystemActorV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    cart: db.findMany(db.models.cart),
    cartItem: db.findMany(db.models.cartItem),
    cartSubmission: db.findMany(db.models.cartSubmission),
  },
  contracts: {
    addToCart: addToCartV1,
    addReleaseCartItem: addReleaseCartItemV1,
  },
});
