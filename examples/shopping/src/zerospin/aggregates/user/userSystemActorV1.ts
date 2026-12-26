import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { addReleaseCartItemV1 } from './contracts/addReleaseCartItemV1';
import { addToCartV1 } from './contracts/addToCartV1';
import { cartV1 } from './models/cart/CartV1';
import { cartItemV1 } from './models/cartItem/CartItemV1';
import { purchaseV1 } from './models/purchase/PurchaseV1';
import { purchaseItemV1 } from './models/purchaseItem/PurchaseItemV1';

const db = sdk.makeQueryDbVersion({
  models: {
    cart: cartV1,
    cartItem: cartItemV1,
    purchase: purchaseV1,
    purchaseItem: purchaseItemV1,
  },
});
export const userSystemActorV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    cart: db.findMany(db.models.cart),
    cartItem: db.findMany(db.models.cartItem),
    purchase: db.findMany(db.models.purchase),
    purchaseItem: db.findMany(db.models.purchaseItem),
  },
  contracts: {
    addToCart: addToCartV1,
    addReleaseCartItem: addReleaseCartItemV1,
  },
});
