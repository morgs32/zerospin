import type { ISystem } from '@zerospin/core/system/types';
import * as sdk from '@zerospin/sdk';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { vi } from 'vitest';

import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { cartItemV1 } from '../src/zerospin/aggregates/user/models/cartItem/CartItemV1.ts';
import { cartSubmissionV1 } from '../src/zerospin/aggregates/user/models/cartSubmission/CartSubmissionV1.ts';
import { userAggregate } from '../src/zerospin/aggregates/user/userAggregate.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { checkoutV1 } from '../src/zerospin/services/marketplace/models/checkout/CheckoutV1.ts';
import { orderV1 } from '../src/zerospin/services/marketplace/models/order/OrderV1.ts';
import { promotionReservationV1 } from '../src/zerospin/services/marketplace/models/promotionReservation/PromotionReservationV1.ts';
import { halfOffPromotion } from '../src/zerospin/services/marketplace/promotionPolicy.ts';
import { ShoppingProviders } from '../src/zerospin/ShoppingProviders.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';
import { system } from '../src/zerospin/system.ts';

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
    cartSubmission: cartSubmissionV1,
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

export const checkoutHarness = makeCheckoutHarness(system);

export function makeCheckoutHarness<SYSTEM extends ISystem>(
  shoppingSystem: SYSTEM,
) {
  return Effect.gen(function* () {
    const providers = yield* Effect.provide(
      ShoppingProviders,
      ShoppingProvidersLive,
    );
    const pay = vi.fn(providers.pay);
    const harness = yield* makeSystemHarness({
      system: shoppingSystem,
      layer: () => payLayer(pay),
    });
    const read = Effect.all({
      carts: harness.systemApi.executeAggregateQuery({
        ...user,
        query: userDb.findMany(cartV1, { with: { items: true } }),
      }),
      submissions: harness.systemApi.executeAggregateQuery({
        ...user,
        query: userDb.findMany(cartSubmissionV1, {
          where: { batch: { isNotNull: true } },
          orderBy: { id: 'asc' },
        }),
      }),
      checkouts: harness.systemApi.executeServiceQuery({
        ...marketplace,
        query: marketplaceDb.findMany(checkoutV1),
      }),
      orders: harness.systemApi.executeServiceQuery({
        ...marketplace,
        query: marketplaceDb.findMany(orderV1),
      }),
      reservations: harness.systemApi.executeServiceQuery(reservations),
    });
    return { ...harness, read, pay };
  });
}
