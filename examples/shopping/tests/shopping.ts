import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { cartItemV1 } from '../src/zerospin/aggregates/user/models/cartItem/CartItemV1.ts';
import { purchaseV1 } from '../src/zerospin/aggregates/user/models/purchase/PurchaseV1.ts';
import { purchaseItemV1 } from '../src/zerospin/aggregates/user/models/purchaseItem/PurchaseItemV1.ts';
import { userAggregate } from '../src/zerospin/aggregates/user/userAggregate.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { promotionReservationV1 } from '../src/zerospin/services/marketplace/models/promotionReservation/PromotionReservationV1.ts';
import { halfOffPromotion } from '../src/zerospin/services/marketplace/promotionPolicy.ts';
import { ShoppingProviders } from '../src/zerospin/ShoppingProviders.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';

export const user = {
  aggregateName: userAggregate.name,
  aggregateVersion: 1,
  aggregateId: 'user_one',
} as const;
export const shopper = {
  ...user,
  kind: 'actor',
  origin: 'session',
  actorName: 'user',
  actorVersion: 1,
  claims: {
    aggregateId: user.aggregateId,
    identity: { userId: user.aggregateId },
    claims: {},
    projection: {},
    identityBindings: {},
  },
  nodeId: 'node_shopper',
  sessionName: 'shopperSession',
  sessionId: 'sesn_shopper',
} as const;
export const marketplace = {
  serviceName: marketplaceServiceReleaseV1.name,
  serviceVersion: marketplaceServiceReleaseV1.version,
} as const;
export const catalog = {
  ...marketplace,
  kind: 'actor',
  origin: 'session',
  actorName: 'catalog',
  actorVersion: 1,
  claims: { identity: { userId: user.aggregateId }, claims: {} },
  nodeId: 'node_catalog',
  sessionName: 'catalogSession',
  sessionId: 'sesn_catalog',
} as const;
const userContract = { ...shopper, contractVersion: 1 } as const;
export const addToCart = { ...userContract, commandName: 'addToCart' } as const;
export const applyPromotion = {
  ...userContract,
  commandName: 'applyPromotion',
} as const;
export const removePromotion = {
  ...userContract,
  commandName: 'removePromotion',
} as const;
export const checkout = { ...userContract, commandName: 'checkout' } as const;
export const createProduct = {
  ...marketplace,
  kind: 'actor',
  actorName: 'system',
  actorVersion: 1,
  origin: 'system',
  contractVersion: 1,
  commandName: 'createProduct',
} as const;

export const positions = {
  1: { id: 'cmd_one', sessionIndex: 1, pushIndex: 1 },
  2: { id: 'cmd_two', sessionIndex: 2, pushIndex: 2 },
  3: { id: 'cmd_three', sessionIndex: 3, pushIndex: 3 },
  4: { id: 'cmd_four', sessionIndex: 4, pushIndex: 4 },
  5: { id: 'cmd_five', sessionIndex: 5, pushIndex: 5 },
  6: { id: 'cmd_six', sessionIndex: 6, pushIndex: 6 },
} as const;

export const userDb = sdk.makeQueryDbVersion({
  models: {
    cart: cartV1,
    cartItem: cartItemV1,
    purchase: purchaseV1,
    purchaseItem: purchaseItemV1,
  },
});
export const marketplaceDb = sdk.makeQueryDbVersion({
  models: marketplaceServiceReleaseV1.models,
});

export const releasePromotion = {
  ...marketplace,
  kind: 'actor',
  actorName: 'system',
  actorVersion: 1,
  origin: 'system',
  commandName: 'releasePromotion',
  contractVersion: 1,
} as const;
export const reservations = {
  ...marketplace,
  query: marketplaceDb.findMany(promotionReservationV1),
};

export const product = { id: 'prd_one', name: 'T-shirt', price: 2001 } as const;
export const cartItem = {
  newCartId: 'crt_one',
  newCartItemId: 'cit_one',
  product,
  quantity: 1,
} as const;
export const selection = {
  cartId: 'crt_one',
  reservationId: 'prv_one',
  promotion: halfOffPromotion,
} as const;

export function payLayer(pay: typeof ShoppingProviders.Service.pay) {
  return Layer.effect(
    ShoppingProviders,
    Effect.map(ShoppingProviders, providers => ({ ...providers, pay })),
  ).pipe(Layer.provide(ShoppingProvidersLive));
}

export function openCheckout(
  props: {
    purchaseCartId?: `crt_${string}`;
    subtotal?: number | null;
    total?: number | null;
    paymentState?: 'preparing' | 'pending' | 'paid';
    checkoutPurchaseId?: 'pur_one' | null;
    action?: 'apply' | 'remove';
    reservationId?: `prv_${string}`;
  } = {},
) {
  const {
    purchaseCartId = selection.cartId,
    subtotal = null,
    total = null,
    paymentState = 'preparing',
    checkoutPurchaseId = 'pur_one',
    action = 'apply',
    reservationId = 'prv_one',
  } = props;
  return Effect.gen(function* () {
    const store = yield* openTestDb(userDb.models);
    const { db, config } = store;
    const timestamps = { createdAt: new Date(0), updatedAt: new Date(0) };
    db.insert(config.schema.purchase)
      .values({
        ...timestamps,
        id: 'pur_one',
        reservationId: selection.reservationId,
        cartId: purchaseCartId,
        subtotal,
        total,
        paymentState,
        labelState: 'none',
        trackingRefreshSequence: 0,
        trackingRefreshPending: false,
      })
      .run();
    db.insert(config.schema.cart)
      .values({
        ...timestamps,
        id: selection.cartId,
        checkoutPurchaseId,
        lastRemovedReservationId: null,
        promotion: Schema.encodeSync(cartV1.table.codec.fields.promotion)(
          action === 'remove'
            ? null
            : { promotion: halfOffPromotion, reservationId },
        ),
      })
      .run();
    return store;
  });
}
