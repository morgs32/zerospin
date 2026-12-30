import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { shoppingLogin } from '../../../verifyClerkIdentity';
import { addToCartV1 } from '../contracts/addToCartV1';
import { applyPromotionV1 } from '../contracts/applyPromotionV1';
import { checkoutV1 } from '../contracts/checkoutV1';
import { removeFromCartV1 } from '../contracts/removeFromCartV1';
import { removePromotionV1 } from '../contracts/removePromotionV1';
import { updateCartItemQuantityV1 } from '../contracts/updateCartItemQuantityV1';
import { cartV1 } from '../models/cart/CartV1';
import { cartItemV1 } from '../models/cartItem/CartItemV1';
import { cartSubmissionV1 } from '../models/cartSubmission/CartSubmissionV1';

const db = sdk.makeQueryDbVersion({
  models: {
    cart: cartV1,
    cartItem: cartItemV1,
    cartSubmission: cartSubmissionV1,
  },
});
export const userActorV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'user' }),
  version: 1,
  db,
  exposedModels: db.models,
  session: {},
  authentication: shoppingLogin,
  authorize: ({ identity, aggregateId }) =>
    identity.userId === aggregateId
      ? Effect.void
      : Effect.fail(new server.ActorAccessDenied()),
  contracts: {
    addToCart: addToCartV1,
    applyPromotion: applyPromotionV1,
    removePromotion: removePromotionV1,
    removeFromCart: removeFromCartV1,
    updateCartItemQuantity: updateCartItemQuantityV1,
    checkout: checkoutV1,
  },
  selections: {
    cart: db.findMany(cartV1),
    cartItem: db.findMany(cartItemV1),
    cartSubmission: db.findMany(cartSubmissionV1),
  },
});
