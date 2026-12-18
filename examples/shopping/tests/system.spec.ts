import { describe, expect, it } from '@effect/vitest';
import { executeExternalRequest } from '@zerospin/core/contracts/externalExecution/executeExternalRequest';
import * as sdk from '@zerospin/sdk';
import {
  executeAggregateSessionCommand,
  makeSystemHarness,
} from '@zerospin/sdk/testing';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { addReleaseCartItemV2 } from '../src/zerospin/aggregates/user/contracts/addReleaseCartItemV2.ts';
import { getExternalPurchaseQuoteV1 } from '../src/zerospin/aggregates/user/contracts/getExternalPurchaseQuoteV1.ts';
import { updateCartItemQuantityV1 } from '../src/zerospin/aggregates/user/contracts/updateCartItemQuantityV1.ts';
import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { cartItemV1 } from '../src/zerospin/aggregates/user/models/cartItem/CartItemV1.ts';
import { purchaseV1 } from '../src/zerospin/aggregates/user/models/purchase/PurchaseV1.ts';
import { purchaseItemV1 } from '../src/zerospin/aggregates/user/models/purchaseItem/PurchaseItemV1.ts';
import { userAggregateReleaseV1 } from '../src/zerospin/aggregates/user/userAggregateReleaseV1.ts';
import { userAggregateReleaseV3 } from '../src/zerospin/aggregates/user/userAggregateReleaseV3.ts';
import { seeds } from '../src/zerospin/seeds.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { productV1 } from '../src/zerospin/services/marketplace/models/product/ProductV1.ts';
import { promotionReservationV1 } from '../src/zerospin/services/promotion/models/promotionReservation/PromotionReservationV1.ts';
import { promotionServiceReleaseV1 } from '../src/zerospin/services/promotion/promotionServiceReleaseV1.ts';
import { shopperSessionDefinition } from '../src/zerospin/shopperSessionDefinition.ts';
import { ShoppingProviders } from '../src/zerospin/ShoppingProviders.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';
import { system } from '../src/zerospin/system.ts';

describe('Shopping cart', () => {
  it.effect(
    'commits each shopper command on User release 3 before returning its outcome',
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSystemHarness({ system });
        const release = userAggregateReleaseV3;
        const aggregateId = 'user_one';
        const session = yield* harness.openAggregateSession({
          definition: shopperSessionDefinition,
          aggregateId,
          claims: { userId: aggregateId, aggregateId },
        });
        const db = sdk.makeQueryDbVersion({ models: release.models });
        const cartRead = {
          aggregateName: release.name,
          aggregateVersion: release.version,
          aggregateId,
          query: db.findFirst(cartV1, {
            where: { id: { eq: 'crt_one' } },
            with: { items: true },
          }),
        };
        expect(release.models.cartItem.indexes).toEqual([
          {
            name: 'cartItem_cartId_productId_unique',
            columns: ['cartId', 'productId'],
            unique: true,
          },
        ]);
        const product = {
          id: 'prd_one',
          name: 'T-shirt',
          price: 2000,
        } as const;
        const first = yield* executeAggregateSessionCommand({
          session,
          contractName: 'addToCart',
          payload: {
            newCartId: 'crt_one',
            newCartItemId: 'cit_one',
            product,
            quantity: 2,
          },
        });
        expect(first.result._tag).toBe('Success');
        const firstCart =
          yield* harness.systemApi.executeAggregateQuery(cartRead);
        expect(firstCart?.items).toMatchObject([
          { id: 'cit_one', quantity: 2 },
        ]);

        const second = yield* executeAggregateSessionCommand({
          session,
          contractName: 'addToCart',
          payload: {
            newCartId: 'crt_other',
            newCartItemId: 'cit_other',
            product,
            quantity: 3,
          },
        });
        expect(second.result._tag).toBe('Success');
        const merged = yield* harness.systemApi.executeAggregateQuery(cartRead);
        expect(merged?.items).toMatchObject([
          { id: 'cit_one', productId: 'prd_one', quantity: 5 },
        ]);

        const repriced = yield* executeAggregateSessionCommand({
          session,
          contractName: 'addToCart',
          payload: {
            newCartId: 'crt_repriced',
            newCartItemId: 'cit_repriced',
            product: { ...product, name: 'New preview', price: 3000 },
            quantity: 1,
          },
        });
        expect(repriced.result._tag).toBe('Success');
        const updated = yield* executeAggregateSessionCommand({
          session,
          contractName: 'updateCartItemQuantity',
          payload: { cartItemId: 'cit_one', quantity: 4 },
        });
        expect(updated.result._tag).toBe('Success');
        const finalCart =
          yield* harness.systemApi.executeAggregateQuery(cartRead);
        expect(finalCart?.items).toMatchObject([
          {
            id: 'cit_one',
            cartId: 'crt_one',
            productId: 'prd_one',
            name: 'T-shirt',
            price: 2000,
            quantity: 4,
          },
        ]);
      }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );

  it.effect('enforces the shopper identity and selected Actor grants', () =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      const aggregateId = 'user_one';
      const claims = { userId: aggregateId, aggregateId };
      const wrongShopper = yield* harness
        .openAggregateSession({
          definition: shopperSessionDefinition,
          aggregateId,
          claims: { ...claims, userId: 'user_other' },
        })
        .pipe(Effect.exit);
      expect(
        Option.getOrUndefined(Exit.findErrorOption(wrongShopper))?.code,
      ).toBe('aggregate-authorization-failed');

      const ungranted = yield* harness
        .openAggregateSession({
          definition: {
            ...shopperSessionDefinition,
            contracts: { addReleaseCartItem: addReleaseCartItemV2 },
          },
          aggregateId,
          claims,
        })
        .pipe(Effect.exit);
      expect(Option.getOrUndefined(Exit.findErrorOption(ungranted))?.code).toBe(
        'system-harness-command-forbidden',
      );

      const missingModels = yield* harness
        .openAggregateSession({
          definition: {
            ...shopperSessionDefinition,
            models: {},
            modelNames: [],
          },
          aggregateId,
          claims,
        })
        .pipe(Effect.exit);
      expect(
        Option.getOrUndefined(Exit.findErrorOption(missingModels))?.code,
      ).toBe('actor-capability-mismatch');

      const session = yield* harness.openAggregateSession({
        definition: {
          ...shopperSessionDefinition,
          claimsSchema: Schema.Struct({
            userId: Schema.NumberFromString,
            aggregateId: Schema.String,
          }),
          contracts: {
            updateCartItemQuantity: updateCartItemQuantityV1,
          },
        },
        aggregateId: '32',
        claims: { userId: 32, aggregateId: '32' },
      });
      const outsideSession = {
        session,
        contractName: 'addToCart',
        payload: {
          newCartId: 'crt_one',
          newCartItemId: 'cit_one',
          product: { id: 'prd_one', name: 'T-shirt', price: 2000 },
          quantity: 1,
        },
      } as const;
      const refused = yield* executeAggregateSessionCommand(
        // @ts-expect-error This session selected only updateCartItemQuantity.
        outsideSession,
      ).pipe(Effect.exit);
      expect(Option.getOrUndefined(Exit.findErrorOption(refused))?.code).toBe(
        'system-harness-command-forbidden',
      );
    }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );

  it.effect('refuses an overflowing addition without changing the line', () =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      const db = sdk.makeQueryDbVersion({
        models: userAggregateReleaseV1.models,
      });

      yield* harness.push({
        id: 'cmd_shopping_system_spec_4',
        contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_4',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'addToCart',
        payload: {
          newCartId: 'crt_one',
          newCartItemId: 'cit_one',
          product: { id: 'prd_one', name: 'T-shirt', price: 2000 },
          quantity: Number.MAX_SAFE_INTEGER,
        },
      } as const);
      const command = {
        id: 'cmd_shopping_system_spec_5',
        contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_5',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'addToCart',
        payload: {
          newCartId: 'crt_other',
          newCartItemId: 'cit_other',
          product: { id: 'prd_one', name: 'T-shirt', price: 2000 },
          quantity: 1,
        },
      } as const;
      const exit = yield* Effect.exit(harness.push(command));

      if (!Exit.isFailure(exit)) {
        expect.fail('Expected an overflowing quantity to reject');
      }
      expect(Cause.squash(exit.cause)).toMatchObject({
        code: 'cart-quantity-invalid',
      });
      const items = yield* harness.systemApi.executeAggregateQuery({
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        aggregateId: 'user_one',
        query: db.findMany(cartItemV1),
      });
      expect(items).toMatchObject([
        { id: 'cit_one', quantity: Number.MAX_SAFE_INTEGER },
      ]);
    }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );

  it.effect('lets a removed Product return with a new line ID', () =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      const db = sdk.makeQueryDbVersion({
        models: userAggregateReleaseV1.models,
      });

      yield* harness.push({
        id: 'cmd_shopping_system_spec_6',
        contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_6',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'addToCart',
        payload: {
          newCartId: 'crt_one',
          newCartItemId: 'cit_one',
          product: { id: 'prd_one', name: 'T-shirt', price: 2000 },
          quantity: 2,
        },
      } as const);
      yield* harness.push({
        id: 'cmd_shopping_system_spec_7',
        contractVersion:
          userAggregateReleaseV1.contracts.removeFromCart.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_7',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'removeFromCart',
        payload: { id: 'cit_one' },
      } as const);

      const removed = yield* harness.systemApi.executeAggregateQuery({
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        aggregateId: 'user_one',
        query: db.findMany(cartItemV1),
      });
      expect(removed).toEqual([]);

      yield* harness.push({
        id: 'cmd_shopping_system_spec_8',
        contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_8',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'addToCart',
        payload: {
          newCartId: 'crt_other',
          newCartItemId: 'cit_two',
          product: { id: 'prd_one', name: 'T-shirt', price: 2000 },
          quantity: 3,
        },
      } as const);

      const items = yield* harness.systemApi.executeAggregateQuery({
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        aggregateId: 'user_one',
        query: db.findMany(cartItemV1),
      });
      expect(items).toMatchObject([
        { id: 'cit_two', cartId: 'crt_one', productId: 'prd_one', quantity: 3 },
      ]);
    }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );
});

function recordPaymentAttemptTotals(totals: number[]) {
  return Layer.effect(
    ShoppingProviders,
    Effect.map(ShoppingProviders, providers => ({
      ...providers,
      pay: (payload: Parameters<typeof providers.pay>[0]) => {
        totals.push(payload.total);
        return providers.pay(payload);
      },
    })),
  ).pipe(Layer.provide(ShoppingProvidersLive));
}

describe('Shopping checkout', () => {
  // 1. Exhaust the Marketplace read retries under TestClock.
  // 2. Map the failed observation using the original frozen lines.
  // 3. Reject the continuation when the checkout no longer exists.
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
        // 1. Each attempt reads the distinct Product IDs.
        const attempts: number[] = [];
        const request = yield* executeExternalRequest({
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

        // 2. A failed request keeps both lines and supplies no quote.
        const { contract, payload } = external.onFailure;
        const continuation = payload({
          payload: { snapshot },
          failure: observation.failure,
        });
        expect(continuation).toEqual({ snapshot, quote: null });

        // 3. Even a null quote must match a preparing purchase.
        const { readDb } = yield* openTestDb(userAggregateReleaseV1.models);
        const exit = yield* Effect.exit(
          contract.evaluate({
            command: {
              kind: 'system',
              id: 'cmd_stale_quote',
              aggregateName: userAggregateReleaseV1.name,
              aggregateVersion: userAggregateReleaseV1.version,
              aggregateId: 'user_one',
              commandName: contract.commandName,
              contractVersion: contract.version,
              payload: continuation,
            },
            db: readDb,
            claims: null,
          }),
        );
        if (!Exit.isFailure(exit)) expect.fail('Expected a stale quote');
        expect(Cause.squash(exit.cause)).toMatchObject({
          code: 'stale-purchase-quote',
        });
      }),
  );

  for (const price of [2000, 0]) {
    it.effect(
      `pays a ${price} Purchase and redeems its Promotion reservation`,
      () =>
        Effect.gen(function* () {
          const harness = yield* makeSystemHarness({ system });
          const userDb = sdk.makeQueryDbVersion({
            models: userAggregateReleaseV1.models,
          });
          const promotionDb = sdk.makeQueryDbVersion({
            models: promotionServiceReleaseV1.models,
          });

          yield* harness.push({
            id: 'cmd_shopping_system_spec_9',
            contractVersion:
              marketplaceServiceReleaseV1.contracts.createProduct.version,
            serviceName: marketplaceServiceReleaseV1.name,
            serviceVersion: marketplaceServiceReleaseV1.version,
            kind: 'actor',
            actorName: 'catalog',
            actorVersion: 1,
            claims: { userId: 'user_one' },
            nodeId: 'node_shopping_system_spec_9',
            sessionName: 'catalogSession',
            pushIndex: 1,

            commandName: 'createProduct',
            payload: {
              id: 'prd_one',
              name: 'T-shirt',
              description: 'A cotton T-shirt',
              price,
            },
          } as const);
          yield* harness.push({
            id: 'cmd_shopping_system_spec_10',
            contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
            aggregateName: userAggregateReleaseV1.name,
            aggregateVersion: userAggregateReleaseV1.version,
            kind: 'actor',
            actorName: 'user',
            actorVersion: 1,
            claims: { aggregateId: 'user_one', userId: 'user_one' },
            nodeId: 'node_shopping_system_spec_10',
            sessionName: 'shopperSession',
            pushIndex: 1,

            aggregateId: 'user_one',
            commandName: 'addToCart',
            payload: {
              newCartId: 'crt_one',
              newCartItemId: 'cit_one',
              product: {
                id: 'prd_one',
                name: 'Untrusted preview',
                price: price + 123,
              },
              quantity: 1,
            },
          } as const);
          yield* harness.push({
            id: 'cmd_shopping_system_spec_11',
            contractVersion:
              userAggregateReleaseV1.contracts.applyPromotion.version,
            aggregateName: userAggregateReleaseV1.name,
            aggregateVersion: userAggregateReleaseV1.version,
            kind: 'actor',
            actorName: 'user',
            actorVersion: 1,
            claims: { aggregateId: 'user_one', userId: 'user_one' },
            nodeId: 'node_shopping_system_spec_11',
            sessionName: 'shopperSession',
            pushIndex: 1,

            aggregateId: 'user_one',
            commandName: 'applyPromotion',
            payload: { cartId: 'crt_one', reservationId: 'prv_one' },
          } as const);
          yield* harness.flush();

          const reservationSelection = promotionDb.findFirst(
            promotionReservationV1,
            {
              where: { id: { eq: 'prv_one' } },
            },
          );
          const reserved = yield* harness.systemApi.executeServiceQuery({
            serviceName: promotionServiceReleaseV1.name,
            serviceVersion: promotionServiceReleaseV1.version,
            query: reservationSelection,
          });
          expect(reserved?.status).toBe('reserved');

          yield* harness.push({
            id: 'cmd_shopping_system_spec_12',
            contractVersion: userAggregateReleaseV1.contracts.checkout.version,
            aggregateName: userAggregateReleaseV1.name,
            aggregateVersion: userAggregateReleaseV1.version,
            kind: 'actor',
            actorName: 'user',
            actorVersion: 1,
            claims: { aggregateId: 'user_one', userId: 'user_one' },
            nodeId: 'node_shopping_system_spec_12',
            sessionName: 'shopperSession',
            pushIndex: 1,

            aggregateId: 'user_one',
            commandName: 'checkout',
            payload: {
              cartId: 'crt_one',
              purchaseId: 'pur_one',
              reservationId: 'prv_one',
            },
          } as const);
          const edit = {
            id: 'cmd_shopping_system_spec_13',
            contractVersion:
              userAggregateReleaseV1.contracts.updateCartItemQuantity.version,
            aggregateName: userAggregateReleaseV1.name,
            aggregateVersion: userAggregateReleaseV1.version,
            kind: 'actor',
            actorName: 'user',
            actorVersion: 1,
            claims: { aggregateId: 'user_one', userId: 'user_one' },
            nodeId: 'node_shopping_system_spec_13',
            sessionName: 'shopperSession',
            pushIndex: 1,

            aggregateId: 'user_one',
            commandName: 'updateCartItemQuantity',
            payload: { cartItemId: 'cit_one', quantity: 2 },
          } as const;
          const editExit = yield* Effect.exit(harness.push(edit));
          if (!Exit.isFailure(editExit)) {
            expect.fail('Expected checkout to lock cart quantity changes');
          }
          expect(Cause.squash(editExit.cause)).toMatchObject({
            code: 'cart-checkout-in-progress',
          });
          yield* harness.flush();

          const purchase = yield* harness.systemApi.executeAggregateQuery({
            aggregateName: userAggregateReleaseV1.name,
            aggregateVersion: userAggregateReleaseV1.version,
            aggregateId: 'user_one',
            query: userDb.findFirst(purchaseV1, {
              where: { id: { eq: 'pur_one' } },
            }),
          });
          const reservation = yield* harness.systemApi.executeServiceQuery({
            serviceName: promotionServiceReleaseV1.name,
            serviceVersion: promotionServiceReleaseV1.version,
            query: reservationSelection,
          });
          const purchaseItems = yield* harness.systemApi.executeAggregateQuery({
            aggregateName: userAggregateReleaseV1.name,
            aggregateVersion: userAggregateReleaseV1.version,
            aggregateId: 'user_one',
            query: userDb.findMany(purchaseItemV1, {
              where: { purchaseId: { eq: 'pur_one' } },
            }),
          });
          const cartItems = yield* harness.systemApi.executeAggregateQuery({
            aggregateName: userAggregateReleaseV1.name,
            aggregateVersion: userAggregateReleaseV1.version,
            aggregateId: 'user_one',
            query: userDb.findMany(cartItemV1),
          });
          expect(purchase).toMatchObject({
            paymentState: 'paid',
            reservationId: 'prv_one',
            subtotal: price,
            total: price / 2,
          });
          expect(reservation).toMatchObject({
            status: 'redeemed',
            purchaseId: 'pur_one',
          });
          expect(purchaseItems).toMatchObject([
            { productId: 'prd_one', name: 'T-shirt', price, quantity: 1 },
          ]);
          expect(cartItems).toEqual([]);
        }).pipe(Effect.provide(sdk.NanoIdFactory)),
    );
  }

  it.effect('refuses checkout without charging an expired reservation', () =>
    Effect.gen(function* () {
      const paymentAttemptTotals: number[] = [];
      const harness = yield* makeSystemHarness({
        system,
        layer: () => recordPaymentAttemptTotals(paymentAttemptTotals),
      });
      const userDb = sdk.makeQueryDbVersion({
        models: userAggregateReleaseV1.models,
      });
      const promotionDb = sdk.makeQueryDbVersion({
        models: promotionServiceReleaseV1.models,
      });

      yield* harness.push({
        id: 'cmd_shopping_system_spec_14',
        contractVersion:
          marketplaceServiceReleaseV1.contracts.createProduct.version,
        serviceName: marketplaceServiceReleaseV1.name,
        serviceVersion: marketplaceServiceReleaseV1.version,
        kind: 'actor',
        actorName: 'catalog',
        actorVersion: 1,
        claims: { userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_14',
        sessionName: 'catalogSession',
        pushIndex: 1,

        commandName: 'createProduct',
        payload: {
          id: 'prd_one',
          name: 'T-shirt',
          description: 'A cotton T-shirt',
          price: 2000,
        },
      } as const);
      yield* harness.push({
        id: 'cmd_shopping_system_spec_15',
        contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_15',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'addToCart',
        payload: {
          newCartId: 'crt_one',
          newCartItemId: 'cit_one',
          product: { id: 'prd_one', name: 'T-shirt', price: 2000 },
          quantity: 1,
        },
      } as const);
      yield* harness.push({
        id: 'cmd_shopping_system_spec_16',
        contractVersion:
          userAggregateReleaseV1.contracts.applyPromotion.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_16',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'applyPromotion',
        payload: { cartId: 'crt_one', reservationId: 'prv_one' },
      } as const);
      yield* harness.flush();

      const reservationSelection = promotionDb.findFirst(
        promotionReservationV1,
        {
          where: { id: { eq: 'prv_one' } },
        },
      );
      const reserved = yield* harness.systemApi.executeServiceQuery({
        serviceName: promotionServiceReleaseV1.name,
        serviceVersion: promotionServiceReleaseV1.version,
        query: reservationSelection,
      });
      expect(reserved?.status).toBe('reserved');

      yield* TestClock.adjust('599999 millis');
      yield* harness.flush();
      const beforeExpiry = yield* harness.systemApi.executeServiceQuery({
        serviceName: promotionServiceReleaseV1.name,
        serviceVersion: promotionServiceReleaseV1.version,
        query: reservationSelection,
      });
      expect(beforeExpiry).toMatchObject({
        status: 'reserved',
        expiresAt: reserved?.expiresAt,
      });

      yield* TestClock.adjust('1 millis');
      yield* harness.flush();
      const released = yield* harness.systemApi.executeServiceQuery({
        serviceName: promotionServiceReleaseV1.name,
        serviceVersion: promotionServiceReleaseV1.version,
        query: reservationSelection,
      });
      expect(released?.status).toBe('released');

      yield* harness.push({
        id: 'cmd_shopping_system_spec_17',
        contractVersion: userAggregateReleaseV1.contracts.checkout.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_17',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'checkout',
        payload: {
          cartId: 'crt_one',
          purchaseId: 'pur_one',
          reservationId: 'prv_one',
        },
      } as const);
      yield* harness.flush();

      const purchase = yield* harness.systemApi.executeAggregateQuery({
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        aggregateId: 'user_one',
        query: userDb.findFirst(purchaseV1, {
          where: { id: { eq: 'pur_one' } },
        }),
      });
      const reservation = yield* harness.systemApi.executeServiceQuery({
        serviceName: promotionServiceReleaseV1.name,
        serviceVersion: promotionServiceReleaseV1.version,
        query: reservationSelection,
      });
      expect(purchase).toMatchObject({
        paymentState: 'refused',
        paymentReference: null,
        reservationId: 'prv_one',
        subtotal: 2000,
      });
      expect(reservation?.status).toBe('released');
      expect(paymentAttemptTotals).toEqual([]);
    }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );

  it.effect('keeps a promotion reusable after refusing an unsafe quote', () =>
    Effect.gen(function* () {
      const paymentAttemptTotals: number[] = [];
      const harness = yield* makeSystemHarness({
        system,
        layer: () => recordPaymentAttemptTotals(paymentAttemptTotals),
      });
      const userDb = sdk.makeQueryDbVersion({
        models: userAggregateReleaseV1.models,
      });
      const promotionDb = sdk.makeQueryDbVersion({
        models: promotionServiceReleaseV1.models,
      });

      yield* harness.push({
        id: 'cmd_shopping_system_spec_18',
        contractVersion:
          marketplaceServiceReleaseV1.contracts.createProduct.version,
        serviceName: marketplaceServiceReleaseV1.name,
        serviceVersion: marketplaceServiceReleaseV1.version,
        kind: 'actor',
        actorName: 'catalog',
        actorVersion: 1,
        claims: { userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_18',
        sessionName: 'catalogSession',
        pushIndex: 1,

        commandName: 'createProduct',
        payload: {
          id: 'prd_one',
          name: 'Sample',
          description: 'A sample',
          price: 2,
        },
      } as const);
      yield* harness.push({
        id: 'cmd_shopping_system_spec_19',
        contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_19',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'addToCart',
        payload: {
          newCartId: 'crt_one',
          newCartItemId: 'cit_one',
          product: { id: 'prd_one', name: 'Sample', price: 2 },
          quantity: Number.MAX_SAFE_INTEGER,
        },
      } as const);
      yield* harness.push({
        id: 'cmd_shopping_system_spec_20',
        contractVersion:
          userAggregateReleaseV1.contracts.applyPromotion.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_20',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'applyPromotion',
        payload: { cartId: 'crt_one', reservationId: 'prv_one' },
      } as const);
      yield* harness.flush();

      const staleSelection = {
        id: 'cmd_shopping_system_spec_21',
        contractVersion: userAggregateReleaseV1.contracts.checkout.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_21',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'checkout',
        payload: {
          cartId: 'crt_one',
          purchaseId: 'pur_stale',
          reservationId: null,
        },
      } as const;
      const selectionExit = yield* Effect.exit(harness.push(staleSelection));
      if (!Exit.isFailure(selectionExit)) {
        expect.fail(
          'Expected checkout with an outdated promotion selection to reject',
        );
      }
      expect(Cause.squash(selectionExit.cause)).toMatchObject({
        code: 'checkout-promotion-selection-changed',
      });
      const beforeCheckout = yield* harness.systemApi.executeAggregateQuery({
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        aggregateId: 'user_one',
        query: userDb.findMany(purchaseV1),
      });
      expect(beforeCheckout).toEqual([]);

      yield* harness.push({
        id: 'cmd_shopping_system_spec_22',
        contractVersion: userAggregateReleaseV1.contracts.checkout.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_22',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'checkout',
        payload: {
          cartId: 'crt_one',
          purchaseId: 'pur_unsafe',
          reservationId: 'prv_one',
        },
      } as const);
      yield* harness.flush();
      const refused = yield* harness.systemApi.executeAggregateQuery({
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        aggregateId: 'user_one',
        query: userDb.findFirst(purchaseV1, {
          where: { id: { eq: 'pur_unsafe' } },
        }),
      });
      const reserved = yield* harness.systemApi.executeServiceQuery({
        serviceName: promotionServiceReleaseV1.name,
        serviceVersion: promotionServiceReleaseV1.version,
        query: promotionDb.findFirst(promotionReservationV1, {
          where: { id: { eq: 'prv_one' } },
        }),
      });
      expect(refused).toMatchObject({
        paymentState: 'refused',
        paymentReference: null,
        reservationId: 'prv_one',
        subtotal: null,
      });
      expect(reserved).toMatchObject({ status: 'reserved', purchaseId: null });
      expect(paymentAttemptTotals).toEqual([]);

      yield* harness.push({
        id: 'cmd_shopping_system_spec_23',
        contractVersion:
          userAggregateReleaseV1.contracts.updateCartItemQuantity.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_23',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'updateCartItemQuantity',
        payload: { cartItemId: 'cit_one', quantity: 1 },
      } as const);
      yield* harness.push({
        id: 'cmd_shopping_system_spec_24',
        contractVersion: userAggregateReleaseV1.contracts.checkout.version,
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        kind: 'actor',
        actorName: 'user',
        actorVersion: 1,
        claims: { aggregateId: 'user_one', userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_24',
        sessionName: 'shopperSession',
        pushIndex: 1,

        aggregateId: 'user_one',
        commandName: 'checkout',
        payload: {
          cartId: 'crt_one',
          purchaseId: 'pur_one',
          reservationId: 'prv_one',
        },
      } as const);
      yield* harness.flush();
      const paid = yield* harness.systemApi.executeAggregateQuery({
        aggregateName: userAggregateReleaseV1.name,
        aggregateVersion: userAggregateReleaseV1.version,
        aggregateId: 'user_one',
        query: userDb.findFirst(purchaseV1, {
          where: { id: { eq: 'pur_one' } },
        }),
      });
      const redeemed = yield* harness.systemApi.executeServiceQuery({
        serviceName: promotionServiceReleaseV1.name,
        serviceVersion: promotionServiceReleaseV1.version,
        query: promotionDb.findFirst(promotionReservationV1, {
          where: { id: { eq: 'prv_one' } },
        }),
      });
      expect(paid).toMatchObject({
        paymentState: 'paid',
        subtotal: 2,
        discount: 1,
        total: 1,
      });
      expect(paymentAttemptTotals).toEqual([1]);
      expect(redeemed).toMatchObject({
        status: 'redeemed',
        purchaseId: 'pur_one',
      });
    }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );

  it.effect(
    'refuses checkout when its Product is unavailable in Marketplace',
    () =>
      Effect.gen(function* () {
        const paymentAttemptTotals: number[] = [];
        const harness = yield* makeSystemHarness({
          system,
          layer: () => recordPaymentAttemptTotals(paymentAttemptTotals),
        });
        const db = sdk.makeQueryDbVersion({
          models: userAggregateReleaseV1.models,
        });

        yield* harness.push({
          id: 'cmd_shopping_system_spec_25',
          contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_system_spec_25',
          sessionName: 'shopperSession',
          pushIndex: 1,

          aggregateId: 'user_one',
          commandName: 'addToCart',
          payload: {
            newCartId: 'crt_one',
            newCartItemId: 'cit_one',
            product: { id: 'prd_missing', name: 'T-shirt', price: 2000 },
            quantity: 1,
          },
        } as const);
        yield* harness.push({
          id: 'cmd_shopping_system_spec_26',
          contractVersion: userAggregateReleaseV1.contracts.checkout.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_system_spec_26',
          sessionName: 'shopperSession',
          pushIndex: 1,

          aggregateId: 'user_one',
          commandName: 'checkout',
          payload: {
            cartId: 'crt_one',
            purchaseId: 'pur_one',
            reservationId: null,
          },
        } as const);
        yield* harness.flush();

        const purchase = yield* harness.systemApi.executeAggregateQuery({
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          aggregateId: 'user_one',
          query: db.findFirst(purchaseV1, { where: { id: { eq: 'pur_one' } } }),
        });

        expect(purchase?.paymentState).toBe('refused');
        expect(purchase?.paymentReference).toBeNull();
        expect(paymentAttemptTotals).toEqual([]);
      }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );
});

describe('Shopping Product creation', () => {
  it.effect('creates a zero-price Product', () =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      const db = sdk.makeQueryDbVersion({
        models: marketplaceServiceReleaseV1.models,
      });

      yield* harness.push({
        id: 'cmd_shopping_system_spec_27',
        contractVersion:
          marketplaceServiceReleaseV1.contracts.createProduct.version,
        serviceName: marketplaceServiceReleaseV1.name,
        serviceVersion: marketplaceServiceReleaseV1.version,
        kind: 'actor',
        actorName: 'catalog',
        actorVersion: 1,
        claims: { userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_27',
        sessionName: 'catalogSession',
        pushIndex: 1,

        commandName: 'createProduct',
        payload: {
          id: 'prd_free',
          name: 'Free sample',
          description: 'A complimentary sample',
          price: 0,
        },
      } as const);

      const product = yield* harness.systemApi.executeServiceQuery({
        serviceName: marketplaceServiceReleaseV1.name,
        serviceVersion: marketplaceServiceReleaseV1.version,
        query: db.findFirst(productV1, { where: { id: { eq: 'prd_free' } } }),
      });
      expect(product).toMatchObject({ id: 'prd_free', price: 0 });
    }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );

  it.effect('rejects a negative price without creating a Product', () =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      const db = sdk.makeQueryDbVersion({
        models: marketplaceServiceReleaseV1.models,
      });
      const command = {
        id: 'cmd_shopping_system_spec_28',
        contractVersion:
          marketplaceServiceReleaseV1.contracts.createProduct.version,
        serviceName: marketplaceServiceReleaseV1.name,
        serviceVersion: marketplaceServiceReleaseV1.version,
        kind: 'actor',
        actorName: 'catalog',
        actorVersion: 1,
        claims: { userId: 'user_one' },
        nodeId: 'node_shopping_system_spec_28',
        sessionName: 'catalogSession',
        pushIndex: 1,

        commandName: 'createProduct',
        payload: {
          id: 'prd_one',
          name: 'T-shirt',
          description: 'A cotton T-shirt',
          price: -1,
        },
      } as const;
      const exit = yield* Effect.exit(harness.push(command));
      const products = yield* harness.systemApi.executeServiceQuery({
        serviceName: marketplaceServiceReleaseV1.name,
        serviceVersion: marketplaceServiceReleaseV1.version,
        query: db.findMany(productV1),
      });

      if (!Exit.isFailure(exit)) {
        expect.fail('Expected a negative Product price to reject');
      }
      expect(Cause.squash(exit.cause)).toMatchObject({
        code: 'product-price-invalid',
      });
      expect(products).toEqual([]);
    }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );
});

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
        id: 'cmd_existing_seed_product',
        kind: 'system',
        serviceName: marketplaceServiceReleaseV1.name,
        serviceVersion: 1,
        commandName: 'createProduct',
        contractVersion: 1,
        payload: {
          id: 'prd_seed-3',
          name: 'Existing',
          description: 'Keep existing data',
          price: 9000,
        },
      });
      expect(Exit.isFailure(yield* Effect.exit(runSeeds))).toBe(true);
      const db = sdk.makeQueryDbVersion({
        models: marketplaceServiceReleaseV1.models,
      });
      const rows = yield* harness.systemApi.executeServiceQuery({
        serviceName: marketplaceServiceReleaseV1.name,
        serviceVersion: marketplaceServiceReleaseV1.version,
        query: db.findMany(productV1),
      });
      expect(rows.map(row => row.id).sort()).toEqual([
        'prd_seed-1',
        'prd_seed-2',
        'prd_seed-3',
      ]);
      expect(rows.find(row => row.id === 'prd_seed-3')?.name).toBe('Existing');
      // A rerun stops immediately on its first existing create; no upsert or recovery occurs.
      expect(Exit.isFailure(yield* Effect.exit(runSeeds))).toBe(true);
      expect(
        yield* harness.systemApi.executeServiceQuery({
          serviceName: marketplaceServiceReleaseV1.name,
          serviceVersion: marketplaceServiceReleaseV1.version,
          query: db.findMany(productV1),
        }),
      ).toEqual(rows);
    }).pipe(Effect.provide(sdk.NanoIdFactory)),
);
