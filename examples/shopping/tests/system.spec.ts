import { describe, expect, it } from '@effect/vitest';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import {
  executeAggregateSessionCommand,
  makeSystemHarness,
} from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { addReleaseCartItemV2 } from '../src/zerospin/aggregates/user/contracts/addReleaseCartItemV2.ts';
import { updateCartItemQuantityV1 } from '../src/zerospin/aggregates/user/contracts/updateCartItemQuantityV1.ts';
import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { userAggregateReleaseV3 } from '../src/zerospin/aggregates/user/userAggregateReleaseV3.ts';
import { seeds } from '../src/zerospin/seeds.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { checkout as checkoutModel } from '../src/zerospin/services/marketplace/models/checkout/checkout.ts';
import { checkoutV1 as marketplaceCheckoutV1 } from '../src/zerospin/services/marketplace/models/checkout/CheckoutV1.ts';
import { productV1 } from '../src/zerospin/services/marketplace/models/product/ProductV1.ts';
import { placeOrder } from '../src/zerospin/services/marketplace/PlaceOrderV1.ts';
import { shopperSessionDefinition } from '../src/zerospin/shopperSessionDefinition.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';
import { system } from '../src/zerospin/system.ts';

import {
  addToCart,
  applyPromotion,
  cartItem,
  checkout,
  checkoutHarness,
  catalog,
  createProduct,
  makeCheckoutHarness,
  marketplace,
  positions,
  product,
  removePromotion,
  selection,
  shopper,
  user,
  userDb,
} from './shopping.ts';

const cart = {
  ...user,
  query: userDb.findMany(cartV1, { with: { items: true } }),
};
const products = {
  ...marketplace,
  query: sdk
    .makeQueryDbVersion({ models: marketplaceServiceReleaseV1.models })
    .findMany(productV1),
};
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

describe('Shopping catalog', () => {
  it.effect.each([
    {
      commandName: 'createProduct',
      payload: { ...product, id: 'prd_two', description: 'Cotton' },
    },
    {
      commandName: 'deleteProduct',
      payload: { id: product.id },
    },
  ] as const)(
    'refuses catalog $commandName and preserves products',
    ({ commandName, payload }) =>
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
          value: { code: 'command-admission-grant-invalid' },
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

describe('Shopping checkout quantities', () => {
  const shoes = { id: 'prd_shoes', name: 'Shoes', price: 2000 } as const;
  const socks = { id: 'prd_socks', name: 'Socks', price: 500 } as const;
  const hat = { id: 'prd_hat', name: 'Hat', price: 1200 } as const;
  const shoesLine = {
    cartItemId: 'cit_shoes',
    productId: shoes.id,
    quantity: 1,
  } as const;
  const socksLine = {
    cartItemId: 'cit_socks',
    productId: socks.id,
    quantity: 2,
  } as const;
  const submission = {
    cartId: 'crt_one',
    submissionId: 'csb_shoes_and_socks',
    attempt: {
      items: [shoesLine, socksLine],
      promotion: null,
      maximumTotal: 3000,
    },
  } as const;

  const cartLines = [
    {
      ...cartItem,
      product: shoes,
      newCartItemId: shoesLine.cartItemId,
      quantity: 1,
    },
    {
      ...cartItem,
      product: socks,
      newCartItemId: socksLine.cartItemId,
      quantity: 2,
    },
  ] as const;

  it.effect.each([
    { timing: 'before', checkoutPosition: 5, extraSocks: 3, extraHat: 4 },
    { timing: 'after', checkoutPosition: 3, extraSocks: 4, extraHat: 5 },
  ] as const)(
    'keeps the extra socks and hat added $timing User executes checkout',
    ({ timing, checkoutPosition, extraSocks, extraHat }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        for (const product of [shoes, socks, hat]) {
          yield* push({
            ...createProduct,
            id: `cmd_create_${product.id}`,
            payload: { ...product, description: product.name },
          });
        }
        yield* push({ ...addToCart, ...positions[1], payload: cartLines[0] });
        yield* push({ ...addToCart, ...positions[2], payload: cartLines[1] });
        const stagedCheckout = {
          ...checkout,
          ...positions[checkoutPosition],
          payload: submission,
        };
        if (timing === 'after') yield* push(stagedCheckout);
        yield* push({
          ...addToCart,
          ...positions[extraSocks],
          payload: {
            ...cartItem,
            product: socks,
            newCartItemId: 'cit_extra_socks',
          },
        });
        yield* push({
          ...addToCart,
          ...positions[extraHat],
          payload: { ...cartItem, product: hat, newCartItemId: 'cit_hat' },
        });
        if (timing === 'before') yield* push(stagedCheckout);

        const pending = yield* read;
        expect(pending.carts[0]?.items).toHaveLength(2);
        expect(pending.carts[0]?.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ productId: socks.id, quantity: 1 }),
            expect.objectContaining({ productId: hat.id, quantity: 1 }),
          ]),
        );
        expect(pending.submissions).toMatchObject([
          {
            id: submission.submissionId,
            batch: { items: submission.attempt.items },
          },
        ]);
        expect(pending.checkouts).toEqual([]);
        expect(pay).not.toHaveBeenCalled();

        yield* flush();
        const placed = yield* read;
        expect(placed.carts).toEqual(pending.carts);
        expect(placed.submissions).toEqual([]);
        expect(placed.checkouts).toMatchObject([
          {
            userId: user.aggregateId,
            cartId: submission.cartId,
            submissionId: submission.submissionId,
            items: submission.attempt.items,
            promotion: null,
            maximumTotal: 3000,
            state: 'placed',
            subtotal: 3000,
            discount: 0,
            total: 3000,
          },
        ]);
        expect(placed.orders).toMatchObject([
          { checkoutId: placed.checkouts[0]?.id, total: 3000 },
        ]);
        expect(pay).toHaveBeenCalledExactlyOnceWith({
          key: placed.orders[0]?.paymentKey,
          total: 3000,
        });
      }),
  );

  it.effect(
    'settles both promoted batches and rejects reuse of their submission IDs',
    () =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        for (const product of [shoes, socks]) {
          yield* push({
            ...createProduct,
            id: `cmd_create_${product.id}`,
            payload: { ...product, description: product.name },
          });
        }
        yield* push({ ...addToCart, ...positions[1], payload: cartLines[0] });
        yield* push({ ...addToCart, ...positions[2], payload: cartLines[1] });
        yield* push({ ...applyPromotion, ...positions[3], payload: selection });
        const promotion = {
          promotion: selection.promotion,
          reservationId: selection.reservationId,
        };
        const first = {
          ...submission,
          attempt: { ...submission.attempt, items: [shoesLine], promotion },
        };
        const second = {
          ...submission,
          submissionId: 'csb_socks',
          attempt: { ...submission.attempt, items: [socksLine], promotion },
        } as const;
        yield* push({ ...checkout, ...positions[4], payload: first });
        yield* push({ ...checkout, ...positions[5], payload: second });
        yield* push({
          ...addToCart,
          ...positions[6],
          payload: {
            ...cartItem,
            product: socks,
            newCartItemId: 'cit_extra_socks',
          },
        });

        expect((yield* read).submissions).toMatchObject([
          { id: first.submissionId, batch: { items: first.attempt.items } },
          { id: second.submissionId, batch: { items: second.attempt.items } },
        ]);
        yield* flush();
        const placed = yield* read;
        expect(placed.carts).toMatchObject([
          { items: [{ productId: socks.id, quantity: 1 }] },
        ]);
        expect(placed.submissions).toEqual([]);
        expect(placed.checkouts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              submissionId: first.submissionId,
              items: first.attempt.items,
              total: 1000,
            }),
            expect.objectContaining({
              submissionId: second.submissionId,
              items: second.attempt.items,
              total: 500,
            }),
          ]),
        );
        expect(placed.orders).toHaveLength(2);
        expect(
          new Set(placed.orders.map(order => order.reservationId)).size,
        ).toBe(2);
        expect(
          placed.reservations.filter(row => row.status === 'redeemed'),
        ).toHaveLength(2);
        expect(pay.mock.calls.map(([payload]) => payload.total)).toEqual([
          1000, 500,
        ]);
        const refused = yield* Effect.exit(
          push({
            ...checkout,
            id: 'cmd_reused_submission',
            sessionIndex: 7,
            pushIndex: 7,
            payload: {
              ...first,
              attempt: {
                ...first.attempt,
                items: [
                  {
                    cartItemId: 'cit_extra_socks',
                    productId: socks.id,
                    quantity: 1,
                  },
                ],
              },
            },
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'checkout-cart-invalid' },
        });
        yield* flush();
        expect(yield* read).toEqual(placed);
        expect(pay).toHaveBeenCalledTimes(2);
      }),
  );

  it.effect(
    'retries only the latest failed handoff with the frozen batch',
    () =>
      Effect.gen(function* () {
        // Exercise the real User commands against an authored Marketplace fixture
        // that fails execution twice before it can commit a checkout decision.
        const placements =
          vi.fn<
            (
              payload: sdk.IInferCommandPayload<typeof placeOrder.payload>,
            ) => void
          >();
        const placement = server.makeServiceContractExtension(placeOrder, {
          models: {},
          operations: {
            createCheckout: marketplaceCheckoutV1.operations.create,
          },
          program: Effect.fn('test.placeOrder')(function* ({
            commandId,
            failures,
            operations,
            payload,
          }) {
            placements(payload);
            if (placements.mock.calls.length <= 2) {
              return yield* failures.duplicate.make({
                message: 'Placement failed before commit.',
              });
            }
            yield* operations.createCheckout({
              resourceId: sdk.prefixId(checkoutModel, commandId),
              attributes: {
                ...payload,
                decisionId: commandId,
                state: 'refused',
                refusalReason: 'product-unavailable',
                pricedItems: [],
                subtotal: null,
                discount: null,
                total: null,
              },
            });
          }),
        });
        const recoverySystem = server.makeSystem({
          name: system.name,
          aggregates: system.aggregates,
          services: {
            marketplace: {
              ...system.services.marketplace,
              releases: {
                1: server.makeService({
                  definition: marketplaceServiceReleaseV1.definition,
                  version: 1,
                  layer: ShoppingProvidersLive,
                  models: marketplaceServiceReleaseV1.models,
                  actors: marketplaceServiceReleaseV1.actors,
                  contracts: {
                    ...marketplaceServiceReleaseV1.contracts,
                  },
                  external: marketplaceServiceReleaseV1.external,
                  scheduledContracts:
                    marketplaceServiceReleaseV1.scheduledContracts,
                  onEvaluatedCommand:
                    marketplaceServiceReleaseV1.onEvaluatedCommand,
                  extensions: {
                    placeOrder: placement,
                    retryCheckout:
                      marketplaceServiceReleaseV1.extensions.retryCheckout,
                    retryPayment:
                      marketplaceServiceReleaseV1.extensions.retryPayment,
                  },
                }),
              },
            },
          },
        });
        const { push, flush, read, pay } =
          yield* makeCheckoutHarness(recoverySystem);
        yield* push({ ...addToCart, ...positions[1], payload: cartLines[0] });
        yield* push({ ...addToCart, ...positions[2], payload: cartLines[1] });
        yield* push({ ...applyPromotion, ...positions[3], payload: selection });
        const frozen = {
          ...submission,
          attempt: {
            ...submission.attempt,
            maximumTotal: 1500,
            promotion: {
              promotion: selection.promotion,
              reservationId: selection.reservationId,
            },
          },
        };
        yield* push({ ...checkout, ...positions[4], payload: frozen });
        expect((yield* read).submissions).toMatchObject([
          { batch: frozen.attempt, submissionFailureId: null },
        ]);
        yield* flush();
        const first = yield* read;
        const firstFailureId = first.submissions[0]?.submissionFailureId;
        if (!firstFailureId)
          throw new Error('Expected the first handoff failure ID.');
        expect(first.checkouts).toEqual([]);
        expect(first.orders).toEqual([]);
        expect(first.reservations).toMatchObject([
          { id: selection.reservationId, status: 'reserved' },
        ]);
        expect(placements).toHaveBeenCalledTimes(1);

        const { cartId, submissionId } = submission;
        const retryPayload = {
          cartId,
          submissionId,
          attempt: { retryOf: firstFailureId },
        };
        for (const [index, change] of [
          { cartId: 'crt_other' },
          { submissionId: 'csb_unknown' },
        ].entries()) {
          const refused = yield* Effect.exit(
            push({
              ...checkout,
              id: `cmd_wrong_submission_${index}`,
              nodeId: 'node_wrong_submission',
              sessionId: 'sesn_wrong_submission',
              sessionIndex: index + 1,
              pushIndex: index + 1,
              payload: { ...retryPayload, ...change },
            }),
          );
          expect(Exit.findErrorOption(refused)).toMatchObject({
            value: { code: 'checkout-submission-retry-stale' },
          });
        }
        yield* flush();
        expect(yield* read).toEqual(first);
        expect(placements).toHaveBeenCalledTimes(1);

        const secondDevice = {
          ...checkout,
          id: 'cmd_second_device_retry',
          nodeId: 'node_second_device',
          sessionId: 'sesn_second_device',
          sessionIndex: 1,
          pushIndex: 1,
          payload: retryPayload,
        } as const;
        yield* push({
          ...removePromotion,
          ...positions[5],
          payload: { cartId },
        });
        yield* push({
          ...addToCart,
          ...positions[6],
          payload: { ...cartLines[1], quantity: 1 },
        });
        yield* push({
          ...checkout,
          id: 'cmd_first_retry',
          sessionIndex: 7,
          pushIndex: 7,
          payload: retryPayload,
        });
        expect((yield* read).submissions).toMatchObject([
          { batch: frozen.attempt, submissionFailureId: null },
        ]);
        yield* flush();
        const second = yield* read;
        const secondFailureId = second.submissions[0]?.submissionFailureId;
        if (!secondFailureId)
          throw new Error('Expected the second handoff failure ID.');
        expect(secondFailureId).not.toBe(firstFailureId);
        expect(second.checkouts).toEqual([]);
        expect(second.orders).toEqual([]);
        expect(placements).toHaveBeenCalledTimes(2);

        const stale = yield* Effect.exit(push(secondDevice));
        expect(Exit.findErrorOption(stale)).toMatchObject({
          value: { code: 'checkout-submission-retry-stale' },
        });
        yield* flush();
        expect(yield* read).toEqual(second);
        expect(placements).toHaveBeenCalledTimes(2);

        yield* push({
          ...checkout,
          id: 'cmd_latest_retry',
          sessionIndex: 8,
          pushIndex: 8,
          payload: {
            cartId,
            submissionId,
            attempt: { retryOf: secondFailureId },
          },
        });
        yield* flush();
        const settled = yield* read;
        expect(settled.submissions).toEqual([]);
        expect(settled.carts).toMatchObject([
          { promotion: null, items: [{ productId: socks.id, quantity: 1 }] },
        ]);
        expect(settled.checkouts).toMatchObject([
          { submissionId, items: submission.attempt.items, state: 'refused' },
        ]);
        expect(settled.orders).toEqual([]);
        expect(settled.reservations).toMatchObject([
          { id: selection.reservationId, status: 'released' },
        ]);
        const placementInput = {
          userId: user.aggregateId,
          cartId,
          submissionId,
          ...frozen.attempt,
        };
        expect(placements.mock.calls).toEqual([
          [placementInput],
          [placementInput],
          [placementInput],
        ]);
        expect(pay).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    {
      name: 'reduced to one',
      edit: {
        commandName: 'updateCartItemQuantity',
        payload: { cartItemId: socksLine.cartItemId, quantity: 1 },
      },
    },
    {
      name: 'removed',
      edit: {
        commandName: 'removeFromCart',
        payload: { id: socksLine.cartItemId },
      },
    },
  ] as const)(
    'refuses the whole submission when socks were $name with no handoff',
    ({ edit }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        for (const product of [shoes, socks]) {
          yield* push({
            ...createProduct,
            id: `cmd_create_${product.id}`,
            payload: { ...product, description: product.name },
          });
        }
        yield* push({ ...addToCart, ...positions[1], payload: cartLines[0] });
        yield* push({ ...addToCart, ...positions[2], payload: cartLines[1] });
        yield* push({
          ...shopper,
          contractVersion: 1,
          ...positions[3],
          ...edit,
        });
        const before = yield* read;

        const refused = yield* Effect.exit(
          push({ ...checkout, ...positions[4], payload: submission }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'checkout-cart-changed' },
        });
        yield* flush();
        expect(yield* read).toEqual(before);
        expect(before.submissions).toEqual([]);
        expect(before.checkouts).toEqual([]);
        expect(before.orders).toEqual([]);
        expect(pay).not.toHaveBeenCalled();
      }),
  );
  it.effect.each([
    {
      name: 'a duplicate line',
      change: { items: [shoesLine, shoesLine] },
      code: 'checkout-cart-invalid',
    },
    {
      name: 'a nonpositive quantity',
      change: { items: [{ ...shoesLine, quantity: 0 }] },
      code: 'checkout-cart-invalid',
    },
    {
      name: 'a negative ceiling',
      change: { maximumTotal: -1 },
      code: 'checkout-cart-invalid',
    },
    {
      name: 'a mismatched product',
      change: { items: [{ ...shoesLine, productId: socks.id }] },
      code: 'checkout-cart-changed',
    },
    {
      name: 'a changed promotion',
      change: {
        promotion: {
          promotion: selection.promotion,
          reservationId: selection.reservationId,
        },
      },
      code: 'checkout-promotion-selection-changed',
    },
  ] as const)(
    'rejects $name before moving any cart quantities',
    ({ change, code }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        yield* push({ ...addToCart, ...positions[1], payload: cartLines[0] });
        const before = yield* read;
        const refused = yield* Effect.exit(
          push({
            ...checkout,
            ...positions[2],
            payload: {
              ...submission,
              attempt: { ...submission.attempt, items: [shoesLine], ...change },
            },
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        yield* flush();
        expect(yield* read).toEqual(before);
        expect(pay).not.toHaveBeenCalled();
      }),
  );
});
