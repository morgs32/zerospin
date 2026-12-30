import { describe, expect, it } from '@effect/vitest';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { readServiceResources } from '@zerospin/system-worker/serviceProjection/readServiceResources';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { marketplaceService } from '../src/zerospin/services/marketplace/marketplaceService.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { checkoutV1 } from '../src/zerospin/services/marketplace/models/checkout/CheckoutV1.ts';
import { orderV1 } from '../src/zerospin/services/marketplace/models/order/OrderV1.ts';
import { product as productModel } from '../src/zerospin/services/marketplace/models/product/product.ts';
import { productV1 } from '../src/zerospin/services/marketplace/models/product/ProductV1.ts';
import { promotionCapacity } from '../src/zerospin/services/marketplace/promotionPolicy.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';
import { system } from '../src/zerospin/system.ts';

import {
  addToCart,
  applyPromotion,
  cartItem,
  checkout,
  checkoutHarness,
  createProduct,
  makeCheckoutHarness,
  marketplace,
  marketplaceDb,
  positions,
  product,
  releasePromotion,
  selection,
  user,
} from './shopping.ts';

const item = {
  cartItemId: cartItem.newCartItemId,
  productId: product.id,
  quantity: 1,
} as const;
const submit = {
  cartId: selection.cartId,
  submissionId: 'csb_one',
  items: [item],
  promotion: {
    promotion: selection.promotion,
    reservationId: selection.reservationId,
  },
  maximumTotal: 5000,
} as const;
const submitAttempt = {
  cartId: submit.cartId,
  submissionId: submit.submissionId,
  attempt: {
    items: submit.items,
    promotion: submit.promotion,
    maximumTotal: submit.maximumTotal,
  },
} as const;
const placeOrder = { ...createProduct, commandName: 'placeOrder' } as const;
const reservePromotion = {
  ...releasePromotion,
  commandName: 'reservePromotion',
} as const;

const retryPayment = {
  ...marketplace,
  kind: 'actor',
  origin: 'session',
  actorName: 'shopper',
  actorVersion: 1,
  contractVersion: 1,
  commandName: 'retryPayment',
  sessionName: 'marketplaceSession',
  claims: {
    identity: { userId: user.aggregateId },
    claims: {},
  },
} as const;
const firstDevice = { nodeId: 'node_one', sessionId: 'sesn_one' } as const;
const secondDevice = { nodeId: 'node_two', sessionId: 'sesn_two' } as const;

// The example catalog is read-only for shoppers. Give the fixture an admin price
// edit that uses the same Marketplace transaction as an ordinary catalog command.
const changeCatalogPrice = sdk.makeContract({
  definition: sdk.defineServiceContract('changeCatalogPrice'),
  version: 1,
  payload: {
    productId: sdk.modelId({ model: productModel }),
    price: sdk.primitives.integer(),
  },
  operations: { updateProduct: productV1.operations.update },
  program: ({ payload, operations }) =>
    operations.updateProduct({
      resourceId: payload.productId,
      attributes: { price: payload.price },
    }),
});
const pricingMarketplace = server.makeService({
  definition: marketplaceService,
  version: 1,
  layer: ShoppingProvidersLive,
  models: marketplaceServiceReleaseV1.models,
  contracts: {
    ...marketplaceServiceReleaseV1.contracts,
    ...marketplaceServiceReleaseV1.scheduled,
  },
  extensions: marketplaceServiceReleaseV1.extensions,
  external: marketplaceServiceReleaseV1.external,
  actors: {
    ...marketplaceServiceReleaseV1.actors,
    system: server.makeActor({
      definition: server.defineServiceActor({ name: 'system' }),
      version: 1,
      db: marketplaceServiceReleaseV1.actors.system.db,
      selections: marketplaceServiceReleaseV1.actors.system.selections,
      contracts: {
        ...marketplaceServiceReleaseV1.actors.system.contracts,
        changeCatalogPrice,
      },
    }),
  },
});
const pricingCheckoutHarness = makeCheckoutHarness(
  server.makeSystem({
    name: system.name,
    aggregates: system.aggregates,
    services: {
      marketplace: {
        ...system.services.marketplace,
        releases: { 1: pricingMarketplace },
      },
    },
  }),
);

describe('Marketplace checkout', () => {
  it.effect.each([
    {
      price: 9000,
      discount: 4500,
      total: 4500,
      state: 'placed',
      refusalReason: null,
    },
    {
      price: 10000,
      discount: 5000,
      total: 5000,
      state: 'placed',
      refusalReason: null,
    },
    {
      price: 11000,
      discount: 5500,
      total: 5500,
      state: 'refused',
      refusalReason: 'maximum-total-exceeded',
    },
    {
      price: 2001,
      discount: 1000,
      total: 1001,
      state: 'placed',
      refusalReason: null,
    },
  ] as const)(
    'commits a $state Checkout at $total cents against the 5000-cent ceiling',
    ({ price, discount, total, state, refusalReason }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        yield* push({
          ...createProduct,
          id: 'cmd_create',
          payload: { ...product, description: 'Cotton', price },
        });
        yield* push({
          ...addToCart,
          ...positions[1],
          payload: {
            ...cartItem,
            product: { ...product, name: 'Cached name', price: 10000 },
          },
        });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        yield* push({ ...checkout, ...positions[3], payload: submitAttempt });
        expect((yield* read).submissions).toMatchObject([
          { id: submit.submissionId },
        ]);
        yield* flush();

        const result = yield* read;
        expect(result.submissions).toEqual([]);
        expect(result.carts).toMatchObject([{ id: submit.cartId, items: [] }]);
        expect(result.checkouts).toMatchObject([
          {
            ...submit,
            userId: user.aggregateId,
            decisionId: expect.stringMatching(/^cmd_marketplace_/),
            state,
            refusalReason,
            pricedItems: [{ ...item, name: product.name, price }],
            subtotal: price,
            discount,
            total,
          },
        ]);
        expect(result.reservations).toMatchObject([
          {
            id: selection.reservationId,
            expiresAt: 600000,
            status: state === 'placed' ? 'redeemed' : 'reserved',
          },
        ]);
        if (state === 'placed') {
          expect(result.orders).toMatchObject([
            {
              checkoutId: result.checkouts[0]?.id,
              items: [{ ...item, name: product.name, price }],
              userId: user.aggregateId,
              paymentState: 'paid',
              paymentEvidence: { state: 'paid', total },
              reservationId: selection.reservationId,
              subtotal: price,
              discount,
              total,
            },
          ]);
          expect(pay).toHaveBeenCalledExactlyOnceWith({
            key: result.orders[0]?.paymentKey,
            total,
          });
        } else {
          expect(result.orders).toEqual([]);
          expect(pay).not.toHaveBeenCalled();
        }
      }),
  );

  it.effect.each([
    { catalogPrice: null, reason: 'product-unavailable', total: null },
    { catalogPrice: 5500, reason: 'maximum-total-exceeded', total: 5500 },
  ] as const)(
    'commits $reason with no promotion and completes the cart handoff',
    ({ catalogPrice, reason, total }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        if (catalogPrice !== null) {
          yield* push({
            ...createProduct,
            id: 'cmd_create',
            payload: { ...product, description: 'Cotton', price: catalogPrice },
          });
        }
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({
          ...checkout,
          ...positions[2],
          payload: {
            ...submitAttempt,
            attempt: { ...submitAttempt.attempt, promotion: null },
          },
        });
        yield* flush();
        const result = yield* read;
        expect(result).toMatchObject({
          submissions: [],
          carts: [{ items: [] }],
          checkouts: [
            { state: 'refused', refusalReason: reason, promotion: null, total },
          ],
          orders: [],
          reservations: [],
        });
        expect(pay).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    {
      reason: 'all promotion uses are held',
      occupied: promotionCapacity,
      ownerId: 'user_other',
    },
    {
      reason: 'the supplied hold belongs to another shopper',
      occupied: 1,
      ownerId: 'user_other',
    },
    {
      reason: 'the supplied hold belongs to another cart',
      occupied: 1,
      ownerId: user.aggregateId,
    },
  ])(
    'refuses promotion checkout at 4500 cents when $reason',
    ({ occupied, ownerId }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        const reservationId =
          occupied === 1 ? 'prv_other_0' : selection.reservationId;
        for (let index = 0; index < occupied; index++) {
          yield* push({
            ...reservePromotion,
            id: `cmd_reserve_${index}`,
            payload: {
              ...selection,
              cartId:
                occupied === 1 && ownerId !== user.aggregateId
                  ? selection.cartId
                  : `crt_other_${index}`,
              userId: occupied === 1 ? ownerId : `user_other_${index}`,
              reservationId: `prv_other_${index}`,
            },
          });
        }
        yield* push({
          ...createProduct,
          id: 'cmd_create',
          payload: { ...product, description: 'Cotton', price: 9000 },
        });
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({
          ...applyPromotion,
          ...positions[2],
          payload: { ...selection, reservationId },
        });
        yield* push({
          ...checkout,
          ...positions[3],
          payload: {
            ...submitAttempt,
            attempt: {
              ...submitAttempt.attempt,
              promotion: { ...submit.promotion, reservationId },
            },
          },
        });
        yield* flush();
        const result = yield* read;
        expect(result.checkouts).toMatchObject([
          {
            state: 'refused',
            refusalReason: 'promotion-unavailable',
            total: 4500,
            promotion: { ...submit.promotion, reservationId },
          },
        ]);
        expect(result.orders).toEqual([]);
        expect(result.submissions).toEqual([]);
        expect(
          result.reservations.filter(row => row.status === 'reserved'),
        ).toHaveLength(occupied);
        expect(
          result.reservations.some(
            row => row.status === 'committed' || row.status === 'redeemed',
          ),
        ).toBe(false);
        expect(pay).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    'claims available capacity after the original hold reaches its deadline',
    () =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        yield* push({
          ...createProduct,
          id: 'cmd_create',
          payload: { ...product, description: 'Cotton' },
        });
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        yield* flush();
        expect((yield* read).reservations).toMatchObject([
          {
            id: selection.reservationId,
            expiresAt: 600000,
            status: 'reserved',
          },
        ]);

        yield* TestClock.adjust('10 minutes');
        yield* push({ ...checkout, ...positions[3], payload: submitAttempt });
        yield* flush();
        const result = yield* read;
        const order = result.orders[0];
        expect(result.checkouts).toMatchObject([
          { state: 'placed', total: 1001 },
        ]);
        expect(order?.reservationId).toMatch(/^prv_/);
        expect(order?.reservationId).not.toBe(selection.reservationId);
        expect(result.reservations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: selection.reservationId,
              expiresAt: 600000,
              status: 'expired',
            }),
            expect.objectContaining({
              id: order?.reservationId,
              status: 'redeemed',
            }),
          ]),
        );
        expect(result.reservations).toHaveLength(2);
        expect(pay).toHaveBeenCalledExactlyOnceWith({
          key: order?.paymentKey,
          total: 1001,
        });
      }),
  );

  it.effect(
    'finishes each cart handoff separately while payment is pending and scopes history to the buyer',
    () =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        const entered = yield* Deferred.make<void>();
        const respond = yield* Deferred.make<void>();
        const provider = pay.getMockImplementation();
        if (provider === undefined)
          return expect.fail('Expected a live payment fixture');
        pay.mockImplementation(input =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(respond)),
            Effect.andThen(provider(input)),
          ),
        );

        yield* push({
          ...createProduct,
          id: 'cmd_create',
          payload: { ...product, description: 'Cotton' },
        });
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({
          ...checkout,
          ...positions[2],
          payload: {
            ...submitAttempt,
            attempt: { ...submitAttempt.attempt, promotion: null },
          },
        });
        const draining = yield* flush().pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const committed = yield* read;
        expect(committed.submissions).toEqual([]);
        expect(committed.carts).toMatchObject([{ items: [] }]);
        expect(committed.checkouts).toMatchObject([
          { state: 'placed', total: 2001 },
        ]);
        expect(committed.orders).toMatchObject([
          { paymentState: 'pending', total: 2001 },
        ]);
        expect(pay).toHaveBeenCalledExactlyOnceWith({
          key: committed.orders[0]?.paymentKey,
          total: 2001,
        });

        const marketplace = marketplaceServiceReleaseV1;
        const shopper = marketplace.actors.shopper;
        const { db, config } = yield* openTestDb(shopper.db.models);
        db.insert(config.schema.checkout)
          .values(
            committed.checkouts.map(row =>
              Schema.encodeSync(checkoutV1.table.codec)(row),
            ),
          )
          .run();
        db.insert(config.schema.order)
          .values(
            committed.orders.map(row =>
              Schema.encodeSync(orderV1.table.codec)(row),
            ),
          )
          .run();
        const own = yield* readServiceResources(db, marketplace, shopper, {
          userId: user.aggregateId,
        });
        const other = yield* readServiceResources(db, marketplace, shopper, {
          userId: 'user_other',
        });
        const guessed = [
          { modelName: 'checkout', id: committed.checkouts[0]?.id },
          { modelName: 'order', id: committed.orders[0]?.id },
        ];
        for (const { modelName, id } of guessed) {
          expect(
            own.find(row => row.modelName === modelName && row.id === id),
          ).toMatchObject({ modelName, id });
          expect(
            other.find(row => row.modelName === modelName && row.id === id),
          ).toBeUndefined();
        }
        yield* push({
          ...addToCart,
          ...positions[3],
          payload: { ...cartItem, newCartItemId: 'cit_later' },
        });
        const later = {
          ...submitAttempt,
          submissionId: 'csb_later',
          attempt: {
            ...submitAttempt.attempt,
            items: [{ ...item, cartItemId: 'cit_later' }],
            promotion: null,
          },
        } as const;
        yield* push({ ...checkout, ...positions[4], payload: later });
        const stillPending = yield* read;
        expect(stillPending.submissions).toMatchObject([
          { id: later.submissionId, batch: { items: later.attempt.items } },
        ]);
        expect(stillPending.orders).toEqual(committed.orders);
        expect(pay).toHaveBeenCalledTimes(1);

        yield* Deferred.succeed(respond, undefined);
        yield* Fiber.join(draining);
        const settled = yield* read;
        expect(settled.submissions).toEqual([]);
        expect(settled.checkouts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              submissionId: later.submissionId,
              items: later.attempt.items,
            }),
          ]),
        );
        expect(settled.orders).toHaveLength(2);
        expect(pay).toHaveBeenCalledTimes(2);
      }),
  );
});

describe('Marketplace payment', () => {
  it.effect.each([
    {
      timing: 'before',
      delay: '6 minutes',
      status: 'reserved',
      sameHold: true,
    },
    { timing: 'at', delay: '10 minutes', status: 'expired', sameHold: false },
  ] as const)(
    'settles a decline $timing expiry and retries at the original agreed amount',
    ({ delay, status, sameHold }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay, systemApi } =
          yield* pricingCheckoutHarness;
        const provider = pay.getMockImplementation()!;
        const entered = yield* Deferred.make<void>();
        const respond = yield* Deferred.make<void>();
        pay.mockImplementationOnce(input =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(respond)),
            Effect.andThen(provider(input)),
            Effect.map(evidence => ({
              ...evidence,
              state: 'declined' as const,
            })),
          ),
        );

        yield* push({
          ...createProduct,
          id: 'cmd_product',
          payload: { ...product, description: 'Cotton', price: 9000 },
        });
        yield* push({
          ...reservePromotion,
          id: 'cmd_hold',
          payload: { ...selection, userId: user.aggregateId },
        });
        yield* push({
          ...placeOrder,
          id: 'cmd_place',
          payload: { ...submit, userId: user.aggregateId },
        });
        const draining = yield* flush().pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        yield* TestClock.adjust(delay);
        const inFlight = yield* read;
        expect(inFlight.orders).toMatchObject([
          { paymentState: 'pending', declineId: null },
        ]);
        expect(inFlight.reservations).toMatchObject([
          { status: 'committed', expiresAt: 600000 },
        ]);

        yield* Deferred.succeed(respond, undefined);
        yield* Fiber.join(draining);
        const declined = yield* read;
        const [order] = declined.orders;
        if (!order?.declineId) {
          expect.fail('Payment did not record a decline ID.');
        }
        expect(order).toMatchObject({
          paymentState: 'declined',
          total: 4500,
          paymentEvidence: {
            state: 'declined',
            key: order.paymentKey,
            total: 4500,
          },
        });
        expect(order.declineId).toMatch(/^cmd_marketplace_/);
        expect(declined.reservations).toMatchObject([
          { status, expiresAt: 600000 },
        ]);
        expect(declined.checkouts).toMatchObject([{ state: 'placed' }]);
        yield* push({
          ...createProduct,
          commandName: 'changeCatalogPrice',
          id: 'cmd_reprice',
          payload: { productId: product.id, price: 12000 },
        });
        expect(
          yield* systemApi.executeServiceQuery({
            ...marketplace,
            query: marketplaceDb.findFirst(productV1, {
              where: { id: { eq: product.id } },
            }),
          }),
        ).toMatchObject({ price: 12000 });

        const retry = {
          ...retryPayment,
          ...firstDevice,
          ...positions[1],
          payload: {
            userId: user.aggregateId,
            orderId: order.id,
            retryOf: order.declineId,
          },
        } as const;
        yield* push(retry);
        const queued = yield* read;
        const [pending] = queued.orders;
        expect(pending).toMatchObject({
          id: order.id,
          paymentState: 'pending',
          declineId: null,
          total: 4500,
          paymentEvidence: null,
        });
        expect(pending?.paymentKey).not.toBe(order.paymentKey);
        expect(pending?.reservationId === order.reservationId).toBe(sameHold);
        expect(pay).toHaveBeenCalledTimes(1);

        yield* flush();
        const paid = yield* read;
        expect(paid.orders).toMatchObject([
          {
            id: order.id,
            paymentState: 'paid',
            total: 4500,
            items: order.items,
          },
        ]);
        expect(
          paid.reservations.filter(row => row.status === 'redeemed'),
        ).toMatchObject([
          { id: pending?.reservationId, expiresAt: sameHold ? 600000 : null },
        ]);
        expect(pay.mock.calls).toEqual([
          [{ key: order.paymentKey, total: 4500 }],
          [{ key: pending?.paymentKey, total: 4500 }],
        ]);
        yield* push(retry);
        yield* flush();
        expect(yield* read).toEqual(paid);
        expect(pay).toHaveBeenCalledTimes(2);
      }),
  );

  it.effect(
    'uses only the latest decline across devices and enforces verified ownership',
    () =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        const provider = pay.getMockImplementation()!;
        const decline = (input: Parameters<typeof pay>[0]) =>
          provider(input).pipe(
            Effect.map(evidence => ({
              ...evidence,
              state: 'declined' as const,
            })),
          );
        pay.mockImplementationOnce(decline).mockImplementationOnce(decline);
        yield* push({
          ...createProduct,
          id: 'cmd_product',
          payload: { ...product, description: 'Cotton' },
        });
        yield* push({
          ...placeOrder,
          id: 'cmd_place',
          payload: { ...submit, promotion: null, userId: user.aggregateId },
        });
        yield* flush();
        const [original] = (yield* read).orders;
        if (!original?.declineId) {
          expect.fail('Payment did not record a decline ID.');
        }

        // Both devices retain the first decision before either reconnects.
        const payload = {
          userId: user.aggregateId,
          orderId: original.id,
          retryOf: original.declineId,
        };
        const retryOne = {
          ...retryPayment,
          ...firstDevice,
          ...positions[1],
          payload,
        };
        const retryTwo = {
          ...retryPayment,
          ...secondDevice,
          ...positions[1],
          id: 'cmd_other_device',
          payload,
        } as const;
        yield* push(retryOne);
        yield* flush();
        const [current] = (yield* read).orders;
        if (!current?.declineId) {
          expect.fail('Retry did not record a new decline ID.');
        }
        expect(current.declineId).not.toBe(original.declineId);
        const refused = yield* Effect.exit(push(retryTwo));
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'payment-decline-not-current' },
        });

        const foreign = yield* Effect.exit(
          push({
            ...retryTwo,
            ...positions[2],
            claims: {
              ...retryPayment.claims,
              identity: { userId: 'user_other' },
            },
            payload: {
              ...payload,
              userId: 'user_other',
              retryOf: current.declineId,
            },
          }),
        );
        expect(Exit.findErrorOption(foreign)).toMatchObject({
          value: { code: 'payment-order-unavailable' },
        });
        yield* flush();
        expect((yield* read).orders).toEqual([current]);
        expect(pay).toHaveBeenCalledTimes(2);

        yield* push({
          ...retryOne,
          ...positions[3],
          payload: { ...payload, retryOf: current.declineId },
        });
        yield* flush();
        const [paid] = (yield* read).orders;
        expect(paid).toMatchObject({
          id: original.id,
          paymentState: 'paid',
          declineId: null,
        });
        expect(
          new Set(pay.mock.calls.map(([request]) => request.key)).size,
        ).toBe(3);
        expect(pay.mock.calls.map(([request]) => request.total)).toEqual([
          2001, 2001, 2001,
        ]);
      }),
  );

  it.effect(
    'cannot settle the new request with a paid response for the previous attempt',
    () =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        const provider = pay.getMockImplementation()!;
        pay.mockImplementationOnce(input =>
          provider(input).pipe(
            Effect.map(evidence => ({
              ...evidence,
              state: 'declined' as const,
            })),
          ),
        );
        yield* push({
          ...createProduct,
          id: 'cmd_product',
          payload: { ...product, description: 'Cotton' },
        });
        yield* push({
          ...reservePromotion,
          id: 'cmd_hold',
          payload: { ...selection, userId: user.aggregateId },
        });
        yield* push({
          ...placeOrder,
          id: 'cmd_place',
          payload: { ...submit, userId: user.aggregateId },
        });
        yield* flush();
        const [order] = (yield* read).orders;
        if (!order?.declineId) expect.fail('Expected the current decline.');
        pay.mockImplementationOnce(({ total }) =>
          provider({ key: order.paymentKey, total }),
        );
        yield* push({
          ...retryPayment,
          ...firstDevice,
          ...positions[1],
          payload: {
            userId: user.aggregateId,
            orderId: order.id,
            retryOf: order.declineId,
          },
        });
        yield* flush();
        const result = yield* read;
        const [current] = result.orders;
        expect(current?.paymentKey).not.toBe(order.paymentKey);
        expect(current).toMatchObject({
          id: order.id,
          paymentState: 'reconciliation-required',
          declineId: null,
          paymentEvidence: null,
        });
        expect(result.reservations).toMatchObject([
          { id: order.reservationId, status: 'committed' },
        ]);
        expect(pay.mock.calls).toEqual([
          [{ key: order.paymentKey, total: 1001 }],
          [{ key: current?.paymentKey, total: 1001 }],
        ]);
      }),
  );

  it.effect.each([
    { name: 'wrong amount', alter: { total: 999 } },
    { name: 'blank evidence', alter: { evidence: '' } },
  ])(
    'retains the commitment after $name even when the hold expires',
    ({ alter }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        const provider = pay.getMockImplementation()!;
        pay.mockImplementationOnce(input =>
          provider(input).pipe(
            Effect.map(evidence => ({ ...evidence, ...alter })),
          ),
        );
        yield* push({
          ...createProduct,
          id: 'cmd_product',
          payload: { ...product, description: 'Cotton' },
        });
        yield* push({
          ...reservePromotion,
          id: 'cmd_hold',
          payload: { ...selection, userId: user.aggregateId },
        });
        const placement = {
          ...placeOrder,
          id: 'cmd_place',
          payload: { ...submit, userId: user.aggregateId },
        } as const;
        yield* push(placement);
        yield* flush();
        yield* TestClock.adjust('10 minutes');
        yield* push(placement);
        yield* flush();
        const uncertain = yield* read;
        const [order] = uncertain.orders;
        if (!order) expect.fail('Placement did not create an Order.');
        expect(order).toMatchObject({
          paymentState: 'reconciliation-required',
          declineId: null,
          paymentEvidence: null,
        });
        expect(uncertain.reservations).toMatchObject([
          {
            id: selection.reservationId,
            status: 'committed',
            expiresAt: 600000,
          },
        ]);
        const refusal = yield* Effect.exit(
          push({
            ...retryPayment,
            ...firstDevice,
            ...positions[1],
            payload: {
              userId: user.aggregateId,
              orderId: order.id,
              retryOf: 'cmd_guessed',
            },
          }),
        );
        expect(Exit.findErrorOption(refusal)).toMatchObject({
          value: { code: 'payment-decline-not-current' },
        });
        yield* flush();
        expect(yield* read).toEqual(uncertain);
        expect(pay).toHaveBeenCalledExactlyOnceWith({
          key: order.paymentKey,
          total: 1001,
        });
      }),
  );

  it.effect.each(['redeem', 'cancel'] as const)(
    'serializes the last promotion use and can %s after another shopper competes for it',
    mode =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        const originalHold = { ...selection, userId: user.aggregateId };
        const other = {
          ...submit,
          userId: 'user_other',
          cartId: 'crt_other',
          submissionId: 'csb_other',
          promotion: { ...submit.promotion, reservationId: null },
        } as const;
        yield* push({
          ...createProduct,
          id: 'cmd_product',
          payload: { ...product, description: 'Cotton' },
        });
        if (mode === 'cancel') {
          const provider = pay.getMockImplementation()!;
          pay.mockImplementationOnce(input =>
            provider(input).pipe(
              Effect.map(evidence => ({
                ...evidence,
                state: 'declined' as const,
              })),
            ),
          );
          yield* push({
            ...reservePromotion,
            id: 'cmd_hold',
            payload: originalHold,
          });
          yield* push({
            ...placeOrder,
            id: 'cmd_place',
            payload: { ...submit, userId: user.aggregateId },
          });
          yield* flush();
          yield* TestClock.adjust('10 minutes');
          yield* flush();
          expect((yield* read).orders).toMatchObject([
            { paymentState: 'declined' },
          ]);
        }
        for (let index = 0; index < promotionCapacity - 1; index++) {
          yield* push({
            ...reservePromotion,
            id: `cmd_reserve_${index}`,
            payload: {
              ...selection,
              cartId: `crt_holder_${index}`,
              userId: `user_holder_${index}`,
              reservationId: `prv_holder_${index}`,
            },
          });
        }

        if (mode === 'redeem') {
          const provider = pay.getMockImplementation()!;
          const entered = yield* Deferred.make<void>();
          const respond = yield* Deferred.make<void>();
          pay.mockImplementationOnce(input =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(respond)),
              Effect.andThen(provider(input)),
            ),
          );
          yield* push({
            ...placeOrder,
            id: 'cmd_place',
            payload: { ...submit, userId: user.aggregateId },
          });
          const draining = yield* flush().pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          yield* push({ ...placeOrder, id: 'cmd_place_other', payload: other });
          const inFlight = yield* read;
          expect(inFlight.orders).toMatchObject([{ paymentState: 'pending' }]);
          expect(inFlight.checkouts).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                userId: other.userId,
                state: 'refused',
                refusalReason: 'promotion-unavailable',
              }),
            ]),
          );
          expect(inFlight.checkouts).toHaveLength(2);
          yield* Deferred.succeed(respond, undefined);
          yield* Fiber.join(draining);
          const result = yield* read;
          expect(result.orders).toMatchObject([{ paymentState: 'paid' }]);
          expect(
            result.reservations.filter(row => row.status === 'redeemed'),
          ).toHaveLength(1);
          expect(pay).toHaveBeenCalledTimes(1);
          return;
        }

        yield* push({
          ...reservePromotion,
          id: 'cmd_other_hold',
          payload: {
            ...selection,
            userId: other.userId,
            cartId: other.cartId,
            reservationId: 'prv_last',
          },
        });
        const before = yield* read;
        const [order] = before.orders;
        if (!order?.declineId) expect.fail('Expected the current decline.');
        yield* push({
          ...retryPayment,
          ...firstDevice,
          ...positions[1],
          payload: {
            userId: user.aggregateId,
            orderId: order.id,
            retryOf: order.declineId,
          },
        });
        yield* flush();
        const cancelled = yield* read;
        expect(cancelled.reservations).toEqual(before.reservations);
        expect(cancelled.orders).toMatchObject([
          {
            id: order.id,
            paymentState: 'cancelled',
            declineId: null,
            total: 1001,
          },
        ]);
        expect(cancelled.checkouts).toMatchObject([
          {
            ...submit,
            state: 'cancelled',
            refusalReason: 'promotion-unavailable',
            decisionId: positions[1].id,
            pricedItems: order.items,
            total: 1001,
          },
        ]);
        expect(pay).toHaveBeenCalledTimes(1);
      }),
  );
});
