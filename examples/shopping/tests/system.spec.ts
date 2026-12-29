import { describe, expect, it } from '@effect/vitest';
import { executeExternalRequest } from '@zerospin/core/contracts/externalExecution/executeExternalRequest';
import * as sdk from '@zerospin/sdk';
import {
  executeAggregateSessionCommand,
  makeSystemHarness,
} from '@zerospin/sdk/testing';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';
import { vi } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { addReleaseCartItemV2 } from '../src/zerospin/aggregates/user/contracts/addReleaseCartItemV2.ts';
import { getExternalPurchaseQuoteV1 } from '../src/zerospin/aggregates/user/contracts/getExternalPurchaseQuoteV1.ts';
import { updateCartItemQuantityV1 } from '../src/zerospin/aggregates/user/contracts/updateCartItemQuantityV1.ts';
import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { purchaseV1 } from '../src/zerospin/aggregates/user/models/purchase/PurchaseV1.ts';
import { userAggregateReleaseV1 } from '../src/zerospin/aggregates/user/userAggregateReleaseV1.ts';
import { userAggregateReleaseV3 } from '../src/zerospin/aggregates/user/userAggregateReleaseV3.ts';
import { seeds } from '../src/zerospin/seeds.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { productV1 } from '../src/zerospin/services/marketplace/models/product/ProductV1.ts';
import { shopperSessionDefinition } from '../src/zerospin/shopperSessionDefinition.ts';
import { ShoppingProviders } from '../src/zerospin/ShoppingProviders.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';
import { system } from '../src/zerospin/system.ts';

import {
  addToCart,
  applyPromotion,
  cartItem,
  catalog,
  checkout,
  createProduct,
  marketplace,
  openCheckout,
  payLayer,
  positions,
  product,
  reservations,
  selection,
  shopper,
  user,
  userDb,
} from './shopping.ts';

const cart = {
  ...user,
  query: userDb.findMany(cartV1, { with: { items: true } }),
};
const purchases = {
  ...user,
  query: userDb.findMany(purchaseV1, { with: { items: true } }),
};
const products = {
  ...marketplace,
  query: sdk
    .makeQueryDbVersion({ models: marketplaceServiceReleaseV1.models })
    .findMany(productV1),
};
const purchase = { ...selection, purchaseId: 'pur_one' } as const;

const shopping = Effect.gen(function* () {
  const providers = yield* Effect.provide(
    ShoppingProviders,
    ShoppingProvidersLive,
  );
  const pay = vi.fn(providers.pay);
  const harness = yield* makeSystemHarness({
    system,
    layer: () => payLayer(pay),
  });
  const read = Effect.all({
    carts: harness.systemApi.executeAggregateQuery(cart),
    purchases: harness.systemApi.executeAggregateQuery(purchases),
    reservations: harness.systemApi.executeServiceQuery(reservations),
  });
  return { ...harness, read, pay };
});

describe('Shopping cart', () => {
  const { aggregateId, claims } = shopper;
  const binding = { definition: shopperSessionDefinition, aggregateId, claims };
  const shopperCart = {
    ...user,
    aggregateVersion: userAggregateReleaseV3.version,
    query: sdk
      .makeQueryDbVersion({ models: userAggregateReleaseV3.models })
      .findMany(cartV1, { with: { items: true } }),
  };

  it.effect(
    'commits each shopper command on User release 3 before returning its outcome',
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSystemHarness({ system });
        const session = yield* harness.openAggregateSession(binding);
        expect(userAggregateReleaseV3.models.cartItem.indexes).toEqual([
          {
            name: 'cartItem_cartId_productId_unique',
            columns: ['cartId', 'productId'],
            unique: true,
          },
        ]);
        const carts = harness.systemApi.executeAggregateQuery(shopperCart);
        const line = {
          id: 'cit_one',
          cartId: 'crt_one',
          productId: 'prd_one',
          name: 'T-shirt',
          price: 2001,
        };
        for (const { payload, quantity } of [
          { payload: { ...cartItem, quantity: 2 }, quantity: 2 },
          {
            payload: {
              newCartId: 'crt_other',
              newCartItemId: 'cit_other',
              quantity: 3,
              product: { ...product, name: 'New preview', price: 3000 },
            },
            quantity: 5,
          },
        ] as const) {
          const added = yield* executeAggregateSessionCommand({
            session,
            contractName: 'addToCart',
            payload,
          });
          expect(added).toEqual({
            _tag: 'Success',
            success: null,
            finalizedAt: expect.any(Date),
          });
          expect(yield* carts).toMatchObject([
            { id: 'crt_one', items: [{ ...line, quantity }] },
          ]);
        }
        const updated = yield* executeAggregateSessionCommand({
          session,
          contractName: 'updateCartItemQuantity',
          payload: { cartItemId: 'cit_one', quantity: 4 },
        });
        expect(updated._tag).toBe('Success');
        expect(yield* carts).toMatchObject([
          { id: 'crt_one', items: [{ ...line, quantity: 4 }] },
        ]);
      }),
  );

  const mismatch = 'actor-capability-mismatch';
  const forbidden = 'system-harness-command-forbidden';
  const missingModels = {
    ...shopperSessionDefinition,
    models: {},
    modelNames: [],
  };
  const ungranted = {
    ...shopperSessionDefinition,
    contracts: { addReleaseCartItem: addReleaseCartItemV2 },
  };
  const other = {
    ...claims,
    identity: { userId: 'user_other' },
    aggregateId: 'user_other',
  };
  for (const [name, change, code] of [
    [
      'verified subject',
      { claims: { ...claims, identity: { userId: 'user_other' } } },
      'session-access-revoked',
    ],
    ['addressed User', { claims: other }, mismatch],
    ['System-only contract', { definition: ungranted }, forbidden],
    ['missing models', { definition: missingModels }, mismatch],
  ] as const) {
    it.effect(`refuses a session with mismatched ${name}`, () =>
      Effect.gen(function* () {
        const { openAggregateSession, systemApi } = yield* makeSystemHarness({
          system,
        });
        const { definition, claims } = { ...binding, ...change };
        const refused = yield* Effect.exit(
          openAggregateSession({ definition, aggregateId, claims }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        expect(yield* systemApi.executeAggregateQuery(shopperCart)).toEqual([]);
      }),
    );
  }

  it.effect(
    'denies a command outside the selected contract set after encoding the subject',
    () =>
      Effect.gen(function* () {
        const { openAggregateSession, systemApi } = yield* makeSystemHarness({
          system,
        });
        const session = yield* openAggregateSession({
          definition: {
            ...shopperSessionDefinition,
            claimsSchema: Schema.Struct({
              ...shopperSessionDefinition.claimsSchema.fields,
              identity: Schema.Struct({ userId: Schema.NumberFromString }),
              aggregateId: Schema.String,
            }),
            contracts: { updateCartItemQuantity: updateCartItemQuantityV1 },
          },
          aggregateId: '32',
          claims: { ...claims, identity: { userId: 32 }, aggregateId: '32' },
        });
        const outsideSession = {
          session,
          contractName: 'addToCart',
          payload: cartItem,
        } as const;
        const refused = yield* executeAggregateSessionCommand(
          // @ts-expect-error This session selected only updateCartItemQuantity.
          outsideSession,
        ).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: forbidden },
        });
        expect(
          yield* systemApi.executeAggregateQuery({
            ...shopperCart,
            aggregateId: '32',
          }),
        ).toEqual([]);
      }),
  );

  const max = Number.MAX_SAFE_INTEGER;
  const update = {
    ...shopper,
    contractVersion: 1,
    commandName: 'updateCartItemQuantity',
  } as const;
  for (const [name, binding, payload] of [
    ['overflow', addToCart, { ...cartItem, newCartItemId: 'cit_other' }],
    ['zero addition', addToCart, { ...cartItem, quantity: 0 }],
    ['zero replacement', update, { cartItemId: 'cit_one', quantity: 0 }],
  ] as const) {
    it.effect(`rejects ${name} without changing the line`, () =>
      Effect.gen(function* () {
        const { push, systemApi } = yield* makeSystemHarness({ system });
        const carts = systemApi.executeAggregateQuery(cart);
        yield* push({
          ...addToCart,
          ...positions[1],
          payload: { ...cartItem, quantity: max },
        });
        const before = yield* carts;
        expect(before).toMatchObject([
          { items: [{ id: 'cit_one', quantity: max }] },
        ]);
        const denied = yield* Effect.exit(
          push({ ...binding, ...positions[2], payload }),
        );
        expect(Exit.findErrorOption(denied)).toMatchObject({
          value: { code: 'cart-quantity-invalid' },
        });
        expect(yield* carts).toEqual(before);
      }),
    );
  }
  it.effect('lets a removed Product return with a new line ID', () =>
    Effect.gen(function* () {
      const { push, systemApi } = yield* makeSystemHarness({ system });
      const carts = systemApi.executeAggregateQuery(cart);
      yield* push({ ...addToCart, ...positions[1], payload: cartItem });
      yield* push({
        ...shopper,
        contractVersion: 1,
        commandName: 'removeFromCart',
        ...positions[2],
        payload: { id: 'cit_one' },
      });
      expect(yield* carts).toMatchObject([{ id: 'crt_one', items: [] }]);
      yield* push({
        ...addToCart,
        ...positions[3],
        payload: {
          ...cartItem,
          newCartId: 'crt_other',
          newCartItemId: 'cit_two',
          quantity: 3,
        },
      });
      const line = {
        id: 'cit_two',
        cartId: 'crt_one',
        productId: 'prd_one',
        quantity: 3,
      };
      expect(yield* carts).toMatchObject([{ id: 'crt_one', items: [line] }]);
    }),
  );
});

describe('Shopping checkout', () => {
  // 1. Exhaust the Marketplace retries using TestClock.
  // 2. Preserve the frozen lines when the request fails.
  // 3. Reject the continuation after checkout disappears.
  it.effect(
    'retries a failed Marketplace read and rejects a stale continuation',
    () =>
      Effect.gen(function* () {
        const snapshot = {
          cartId: 'crt_one',
          purchaseId: 'pur_one',
          items: [
            { id: 'pit_one', productId: 'prd_one', quantity: 1 },
            { id: 'pit_two', productId: 'prd_one', quantity: 2 },
          ],
        } as const;
        const { external } = getExternalPurchaseQuoteV1;
        const attempts: number[] = [];
        // 1. Read each distinct Product once per attempt.
        const request = yield* executeExternalRequest({
          address: { aggregateId: 'usr_one' },
          external,
          payload: { snapshot },
          readServiceApi: (_alias, _release, _method, input) =>
            Effect.gen(function* () {
              expect(input).toEqual({ productIds: ['prd_one'] });
              attempts.push(yield* Clock.currentTimeMillis);
              return yield* sdk.makeZerospinError('service-api-read-failed');
            }),
        }).pipe(Effect.forkChild);
        yield* TestClock.adjust('500 millis');
        const observation = yield* Fiber.join(request);
        expect(attempts).toEqual([0, 250, 500]);
        if (observation._tag !== 'Failure') {
          expect.fail('Expected a failed read');
        }

        // 2. Keep the original snapshot without a quote.
        const { contract, payload } = external.onFailure;
        const continuation = payload({
          payload: { snapshot },
          failure: observation.failure,
        });
        expect(continuation).toEqual({ snapshot, quote: null });

        // 3. No preparing purchase remains.
        const { readDb } = yield* openTestDb(userAggregateReleaseV1.models);
        const exit = yield* Effect.exit(
          contract.evaluate({
            command: {
              kind: 'continuation',
              origin: 'external',
              branch: 'onFailure',
              externalOrigin: {
                parentCommandId: 'cmd_checkout',
                operationIndex: 4,
              },
              id: 'cmd_stale_quote',
              ...user,
              commandName: contract.commandName,
              contractVersion: contract.version,
              payload: continuation,
            },
            db: readDb,
          }),
        );
        expect(Exit.findErrorOption(exit)).toMatchObject({
          value: { code: 'stale-purchase-quote' },
        });
      }),
  );

  const locked = 'cart-checkout-in-progress';
  const unsettled = 'promotion-payment-unsettled';
  for (const [commandName, payload, code, price = 2000, total = 1000] of [
    ['addToCart', cartItem, locked, 0, 0],
    ['updateCartItemQuantity', { cartItemId: 'cit_one', quantity: 2 }, locked],
    ['removeFromCart', { id: 'cit_one' }, locked],
    ['applyPromotion', { ...selection, reservationId: 'prv_new' }, locked],
    ['removePromotion', { cartId: 'crt_one' }, unsettled],
    ['checkout', { ...purchase, purchaseId: 'pur_new' }, locked],
  ] as const) {
    it.effect(
      `blocks ${commandName} while paying for the frozen ${price} cent Product`,
      () =>
        Effect.gen(function* () {
          const { push, flush, read, pay, systemApi } = yield* shopping;
          yield* push({
            ...createProduct,
            id: 'cmd_create',
            payload: { ...product, description: 'Cotton', price },
          });
          expect(yield* systemApi.executeServiceQuery(products)).toMatchObject([
            { id: 'prd_one', price },
          ]);
          yield* push({
            ...addToCart,
            ...positions[1],
            payload: {
              ...cartItem,
              product: {
                ...product,
                name: 'Untrusted preview',
                price: price + 123,
              },
            },
          });
          yield* push({
            ...applyPromotion,
            ...positions[2],
            payload: selection,
          });
          yield* flush();
          expect((yield* read).reservations).toMatchObject([
            { id: 'prv_one', status: 'reserved' },
          ]);
          yield* push({ ...checkout, ...positions[3], payload: purchase });
          const before = yield* read;
          const denied = yield* Effect.exit(
            push({
              ...shopper,
              contractVersion: 1,
              commandName,
              ...positions[4],
              payload,
            }),
          );
          expect(Exit.findErrorOption(denied)).toMatchObject({
            value: { code },
          });
          expect(yield* read).toEqual(before);
          yield* flush();
          expect(yield* read).toMatchObject({
            carts: [{ items: [], promotion: null }],
            purchases: [
              {
                id: 'pur_one',
                paymentState: 'paid',
                reservationId: 'prv_one',
                subtotal: price,
                total,
                items: [
                  { productId: 'prd_one', name: 'T-shirt', price, quantity: 1 },
                ],
              },
            ],
            reservations: [
              { id: 'prv_one', status: 'redeemed', purchaseId: 'pur_one' },
            ],
          });
          expect(pay).toHaveBeenCalledExactlyOnceWith({
            purchaseId: 'pur_one',
            key: 'shopping:user_one:pur_one:payment',
            total,
          });
        }),
    );
  }

  it.effect('refuses checkout without charging an expired reservation', () =>
    Effect.gen(function* () {
      const { push, flush, read, pay } = yield* shopping;
      yield* push({
        ...createProduct,
        id: 'cmd_create',
        payload: { ...product, description: 'Cotton' },
      });
      yield* push({ ...addToCart, ...positions[1], payload: cartItem });
      yield* push({ ...applyPromotion, ...positions[2], payload: selection });
      yield* flush();
      const held = (yield* read).reservations;
      expect(held).toMatchObject([{ status: 'reserved', expiresAt: 600000 }]);
      yield* TestClock.adjust('599999 millis');
      yield* flush();
      expect((yield* read).reservations).toEqual(held);
      yield* TestClock.adjust('1 millis');
      yield* flush();
      expect((yield* read).reservations).toMatchObject([
        { status: 'released' },
      ]);

      const checkoutSnapshot = yield* push({
        ...checkout,
        ...positions[3],
        payload: purchase,
      });
      yield* flush();
      expect(checkoutSnapshot).toEqual({
        cartId: 'crt_one',
        purchaseId: 'pur_one',
        items: [{ id: 'pit_one_one', productId: 'prd_one', quantity: 1 }],
      });
      expect(yield* read).toMatchObject({
        purchases: [
          {
            paymentState: 'refused',
            paymentReference: null,
            reservationId: 'prv_one',
            subtotal: 2001,
          },
        ],
        reservations: [{ id: 'prv_one', status: 'released' }],
      });
      expect(pay).not.toHaveBeenCalled();
    }),
  );

  it.effect.each([
    { name: 'removed', reservationId: null },
    { name: 'different', reservationId: 'prv_other' },
  ])(
    'denies checkout with a $name reservation without starting payment',
    ({ reservationId }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* shopping;
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        yield* flush();
        const before = yield* read;
        const refused = yield* Effect.exit(
          push({
            ...checkout,
            ...positions[3],
            payload: { ...purchase, reservationId },
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'checkout-promotion-selection-changed' },
        });
        yield* flush();
        expect(yield* read).toEqual(before);
        expect(pay).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    'keeps a promotion reusable with a fresh purchase after an unsafe quote',
    () =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* shopping;
        yield* push({
          ...createProduct,
          id: 'cmd_create',
          payload: { ...product, description: 'Sample', price: 2 },
        });
        yield* push({
          ...addToCart,
          ...positions[1],
          payload: { ...cartItem, quantity: Number.MAX_SAFE_INTEGER },
        });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        yield* flush();
        const unsafe = { ...purchase, purchaseId: 'pur_unsafe' };
        yield* push({ ...checkout, ...positions[3], payload: unsafe });
        yield* flush();
        expect(yield* read).toMatchObject({
          purchases: [
            {
              id: 'pur_unsafe',
              paymentState: 'refused',
              paymentReference: null,
              reservationId: 'prv_one',
              subtotal: null,
            },
          ],
          reservations: [{ status: 'reserved', purchaseId: null }],
        });
        yield* push({
          ...shopper,
          contractVersion: 1,
          commandName: 'updateCartItemQuantity',
          ...positions[4],
          payload: { cartItemId: 'cit_one', quantity: 1 },
        });
        const before = yield* read;
        const reused = yield* Effect.exit(
          push({
            ...checkout,
            ...positions[5],
            payload: unsafe,
          }),
        );
        expect(Exit.findErrorOption(reused)).toMatchObject({
          value: { code: 'checkout-cart-invalid' },
        });
        yield* flush();
        expect(yield* read).toEqual(before);
        expect(pay).not.toHaveBeenCalled();

        yield* push({ ...checkout, ...positions[6], payload: purchase });
        yield* flush();
        const paid = yield* read;
        expect(paid.purchases.find(row => row.id === 'pur_one')).toMatchObject({
          paymentState: 'paid',
          subtotal: 2,
          discount: 1,
          total: 1,
        });
        expect(pay).toHaveBeenCalledExactlyOnceWith({
          purchaseId: 'pur_one',
          key: 'shopping:user_one:pur_one:payment',
          total: 1,
        });
        expect(paid.reservations).toMatchObject([
          { status: 'redeemed', purchaseId: 'pur_one' },
        ]);
      }),
  );

  it.effect(
    'refuses checkout when the Product is unavailable in Marketplace',
    () =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* shopping;
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({
          ...checkout,
          ...positions[2],
          payload: { ...purchase, reservationId: null },
        });
        yield* flush();
        expect((yield* read).purchases).toMatchObject([
          { paymentState: 'refused', paymentReference: null },
        ]);
        expect(pay).not.toHaveBeenCalled();
      }),
  );
});

describe('Purchase quote binding', () => {
  const first = { id: 'pit_one', productId: 'prd_one', quantity: 1 } as const;
  const second = { id: 'pit_two', productId: 'prd_two', quantity: 1 } as const;
  const snapshot = {
    cartId: 'crt_one',
    purchaseId: 'pur_one',
    items: [first, second],
  } as const;
  const quoted = { ...first, name: 'T-shirt', price: 2 };
  const other = { ...second, name: 'Hat', price: 2 };
  const quote = { ...snapshot, items: [quoted, other], subtotal: 4 };
  function openQuotedCheckout(change?: Parameters<typeof openCheckout>[0]) {
    return Effect.gen(function* () {
      const { db, config, readDb } = yield* openCheckout(change);
      db.insert(config.schema.purchaseItem)
        .values(
          snapshot.items.map(line => ({
            ...line,
            purchaseId: snapshot.purchaseId,
            name: null,
            price: null,
            createdAt: new Date(0),
            updatedAt: new Date(0),
          })),
        )
        .run();
      return readDb;
    });
  }
  const contract = userAggregateReleaseV1.contracts.applyPurchaseQuote;

  const address = {
    ...user,
    kind: 'continuation',
    origin: 'external',
    branch: 'onSuccess',
    externalOrigin: { parentCommandId: 'cmd_checkout', operationIndex: 4 },
    commandName: 'applyPurchaseQuote',
    contractVersion: 1,
  } as const;
  for (const [field, change, stored] of [
    ['cart', { cartId: 'crt_other' }],
    ['purchase', { purchaseId: 'pur_other' }],
    ['checkout purchase', {}, { checkoutPurchaseId: null }],
    ['purchase cart', {}, { purchaseCartId: 'crt_other' }],
    ['payment state', {}, { paymentState: 'paid' }],
    ['line count', { items: [first] }],
    ['line ID', { items: [{ ...first, id: 'pit_other' }, second] }],
    ['Product', { items: [{ ...first, productId: 'prd_other' }, second] }],
    ['quantity', { items: [{ ...first, quantity: 2 }, second] }],
  ] as const) {
    it.effect(`rejects a stale frozen ${field} before applying the quote`, () =>
      Effect.gen(function* () {
        const db = yield* openQuotedCheckout(stored);
        const payload = { snapshot: { ...snapshot, ...change }, quote };
        const command = { ...address, id: 'cmd_stale', payload } as const;
        const refused = yield* Effect.exit(contract.evaluate({ command, db }));
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'stale-purchase-quote' },
        });
      }),
    );
  }

  for (const [field, change] of [
    ['cart', { cartId: 'crt_other' }],
    ['purchase', { purchaseId: 'pur_other' }],
    ['line count', { items: [quoted], subtotal: 2 }],
    ['duplicate line', { items: [quoted, quoted] }],
    ['line ID', { items: [{ ...quoted, id: 'pit_other' }, other] }],
    ['Product', { items: [{ ...quoted, productId: 'prd_other' }, other] }],
    ['quantity', { items: [{ ...quoted, quantity: 2 }, other], subtotal: 6 }],
    ['subtotal', { subtotal: 5 }],
  ] as const) {
    it.effect(
      `refuses mismatched quote ${field} without committing or paying`,
      () =>
        Effect.gen(function* () {
          const db = yield* openQuotedCheckout();
          const payload = { snapshot, quote: { ...quote, ...change } };
          const command = { ...address, id: 'cmd_quote', payload } as const;
          const { operations } = yield* contract.evaluate({
            command,
            db,
          });
          expect(operations).toMatchObject([
            {
              operationName: 'update',
              resourceId: 'pur_one',
              body: { attributes: { paymentState: 'refused' } },
            },
          ]);
        }),
    );
  }
});

describe('Shopping catalog', () => {
  it.effect.each([
    {
      commandName: 'createProduct',
      code: 'system-harness-command-forbidden',
      payload: { ...product, id: 'prd_two', description: 'Cotton' },
    },
    {
      commandName: 'deleteProduct',
      code: 'system-harness-contract-unregistered',
      payload: { id: product.id },
    },
  ] as const)(
    'refuses catalog $commandName and preserves products',
    ({ commandName, payload, code }) =>
      Effect.gen(function* () {
        const { push, systemApi } = yield* makeSystemHarness({ system });
        yield* push({
          ...createProduct,
          id: 'cmd_seed',
          payload: { ...product, description: 'Cotton' },
        });
        const readProducts = systemApi.executeServiceQuery(products);
        const before = yield* readProducts;
        expect(before).toMatchObject([product]);

        const refused = yield* Effect.exit(
          push({
            ...catalog,
            commandName,
            payload,
            contractVersion: 1,
            id: 'cmd_catalog',
            sessionIndex: 1,
            pushIndex: 1,
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        expect(yield* readProducts).toEqual(before);
      }),
  );

  it.effect('rejects a negative price without creating a Product', () =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      const refused = yield* Effect.exit(
        harness.push({
          ...createProduct,
          id: 'cmd_negative',
          payload: { ...product, description: 'A cotton T-shirt', price: -1 },
        }),
      );
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'product-price-invalid' },
      });
      expect(yield* harness.systemApi.executeServiceQuery(products)).toEqual(
        [],
      );
    }),
  );

  it.effect(
    'stops actual create-only seeds on an existing Product while retaining earlier successes',
    () =>
      Effect.gen(function* () {
        let runSeeds: Effect.Effect<void, unknown> = Effect.die(
          'Seed API was not bound',
        );
        const harness = yield* makeSystemHarness({
          system,
          layer: api => {
            // The seed program uses only the harness's supported Service administrative methods.
            runSeeds = Reflect.apply(seeds, undefined, [api]);
            return Layer.empty;
          },
        });
        yield* harness.push({
          ...createProduct,
          id: 'cmd_existing_seed_product',
          payload: {
            id: 'prd_seed-3',
            name: 'Existing',
            description: 'Keep existing data',
            price: 9000,
          },
        });
        const readProducts = harness.systemApi.executeServiceQuery(products);
        const initial = yield* Effect.exit(runSeeds);
        expect(Exit.findErrorOption(initial)).toMatchObject({
          value: {
            code: 'operation-unique-conflict',
            extra: { modelName: 'product', resourceId: 'prd_seed-3' },
          },
        });
        const rows = yield* readProducts;
        expect(rows.map(row => row.id).sort()).toEqual([
          'prd_seed-1',
          'prd_seed-2',
          'prd_seed-3',
        ]);
        expect(rows.find(row => row.id === 'prd_seed-3')?.name).toBe(
          'Existing',
        );
        const retry = yield* Effect.exit(runSeeds);
        expect(Exit.findErrorOption(retry)).toMatchObject({
          value: {
            code: 'operation-unique-conflict',
            extra: { modelName: 'product', resourceId: 'prd_seed-1' },
          },
        });
        expect(yield* readProducts).toEqual(rows);
      }),
  );
});
