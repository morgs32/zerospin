import { describe, expect, it } from '@effect/vitest';
import { readServiceResources } from '@zerospin/system-worker/serviceProjection/readServiceResources';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { checkoutV1 } from '../src/zerospin/services/marketplace/models/checkout/CheckoutV1.ts';
import { orderV1 } from '../src/zerospin/services/marketplace/models/order/OrderV1.ts';
import { promotionCapacity } from '../src/zerospin/services/marketplace/promotionPolicy.ts';

import {
  addToCart,
  applyPromotion,
  cartItem,
  checkout,
  checkoutHarness,
  createProduct,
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
const reservePromotion = {
  ...releasePromotion,
  commandName: 'reservePromotion',
} as const;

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
        yield* push({ ...checkout, ...positions[3], payload: submit });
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
            status: state === 'placed' ? 'committed' : 'reserved',
          },
        ]);
        if (state === 'placed') {
          expect(result.orders).toMatchObject([
            {
              checkoutId: result.checkouts[0]?.id,
              items: [{ ...item, name: product.name, price }],
              userId: user.aggregateId,
              paymentState: 'pending',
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
          payload: { ...submit, promotion: null },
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
            ...submit,
            promotion: { ...submit.promotion, reservationId },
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
        yield* push({ ...checkout, ...positions[3], payload: submit });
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
              status: 'committed',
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
          payload: { ...submit, promotion: null },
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
          ...submit,
          submissionId: 'csb_later',
          items: [{ ...item, cartItemId: 'cit_later' }],
          promotion: null,
        } as const;
        yield* push({ ...checkout, ...positions[4], payload: later });
        const stillPending = yield* read;
        expect(stillPending.submissions).toMatchObject([
          { id: later.submissionId, batch: { items: later.items } },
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
              items: later.items,
            }),
          ]),
        );
        expect(settled.orders).toHaveLength(2);
        expect(pay).toHaveBeenCalledTimes(2);
      }),
  );
});
