import { describe, expect, it } from '@effect/vitest';
import * as sdk from '@zerospin/sdk';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as TestClock from 'effect/testing/TestClock';

import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { cartItemV1 } from '../src/zerospin/aggregates/user/models/cartItem/CartItemV1.ts';
import { purchaseV1 } from '../src/zerospin/aggregates/user/models/purchase/PurchaseV1.ts';
import { userAggregateReleaseV1 } from '../src/zerospin/aggregates/user/userAggregateReleaseV1.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { promotionReservationV1 } from '../src/zerospin/services/promotion/models/promotionReservation/PromotionReservationV1.ts';
import { promotionServiceReleaseV1 } from '../src/zerospin/services/promotion/promotionServiceReleaseV1.ts';
import { ShoppingProviders } from '../src/zerospin/ShoppingProviders.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';
import { ShoppingSystemApi } from '../src/zerospin/ShoppingSystemApi.ts';
import { system } from '../src/zerospin/system.ts';

describe('Promotion checkout', () => {
  it.effect(
    'releases a declined reservation without affecting a later checkout',
    () =>
      Effect.gen(function* () {
        const paymentKeys: string[] = [];
        const harness = yield* makeSystemHarness({
          system,
          layer: api =>
            Layer.mergeAll(
              Layer.effect(
                ShoppingProviders,
                Effect.map(ShoppingProviders, providers => ({
                  ...providers,
                  pay: ({
                    key,
                    total,
                  }: Parameters<typeof providers.pay>[0]) => {
                    paymentKeys.push(key);
                    expect(total).toBe(1001);
                    return Effect.succeed({
                      key,
                      total,
                      state:
                        key === 'shopping:user_one:pur_one:payment'
                          ? ('declined' as const)
                          : ('paid' as const),
                      reference: `payment:${key}`,
                      evidence: 'Example payment decision',
                    });
                  },
                })),
              ).pipe(Layer.provide(ShoppingProvidersLive)),
              Layer.succeed(ShoppingSystemApi, Effect.succeed(api)),
            ),
        });
        const userDb = sdk.makeQueryDbVersion({
          models: userAggregateReleaseV1.models,
        });
        const promotionDb = sdk.makeQueryDbVersion({
          models: promotionServiceReleaseV1.models,
        });

        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_1',
          contractVersion:
            marketplaceServiceReleaseV1.contracts.createProduct.version,
          serviceName: marketplaceServiceReleaseV1.name,
          serviceVersion: marketplaceServiceReleaseV1.version,
          kind: 'actor',
          actorName: 'catalog',
          actorVersion: 1,
          claims: { userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_1',
          sessionName: 'catalogSession',
          pushIndex: 1,

          commandName: 'createProduct',
          payload: {
            id: 'prd_one',
            name: 'T-shirt',
            description: 'A cotton T-shirt',
            price: 2001,
          },
        } as const);
        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_2',
          contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_2',
          sessionName: 'shopperSession',
          pushIndex: 1,

          aggregateId: 'user_one',
          commandName: 'addToCart',
          payload: {
            newCartId: 'crt_one',
            newCartItemId: 'cit_one',
            product: { id: 'prd_one', name: 'T-shirt', price: 2001 },
            quantity: 1,
          },
        } as const);
        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_3',
          contractVersion:
            userAggregateReleaseV1.contracts.applyPromotion.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_3',
          sessionName: 'shopperSession',
          pushIndex: 1,

          aggregateId: 'user_one',
          commandName: 'applyPromotion',
          payload: { cartId: 'crt_one', reservationId: 'prv_one' },
        } as const);
        yield* harness.flush();
        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_4',
          contractVersion: userAggregateReleaseV1.contracts.checkout.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_4',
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

        const declined = yield* harness.systemApi.executeAggregateQuery({
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          aggregateId: 'user_one',
          query: userDb.findFirst(purchaseV1, {
            where: { id: { eq: 'pur_one' } },
          }),
        });
        const retainedItems = yield* harness.systemApi.executeAggregateQuery({
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          aggregateId: 'user_one',
          query: userDb.findMany(cartItemV1),
        });
        const released = yield* harness.systemApi.executeServiceQuery({
          serviceName: promotionServiceReleaseV1.name,
          serviceVersion: promotionServiceReleaseV1.version,
          query: promotionDb.findFirst(promotionReservationV1, {
            where: { id: { eq: 'prv_one' } },
          }),
        });
        expect(declined).toMatchObject({
          paymentState: 'declined',
          subtotal: 2001,
          discount: 1000,
          total: 1001,
        });
        expect(retainedItems).toMatchObject([{ id: 'cit_one', quantity: 1 }]);
        expect(released).toMatchObject({
          status: 'released',
          purchaseId: 'pur_one',
        });

        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_5',
          contractVersion:
            userAggregateReleaseV1.contracts.applyPromotion.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_5',
          sessionName: 'shopperSession',
          pushIndex: 1,

          aggregateId: 'user_one',
          commandName: 'applyPromotion',
          payload: { cartId: 'crt_one', reservationId: 'prv_two' },
        } as const);
        yield* harness.flush();
        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_6',
          contractVersion: userAggregateReleaseV1.contracts.checkout.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_6',
          sessionName: 'shopperSession',
          pushIndex: 1,

          aggregateId: 'user_one',
          commandName: 'checkout',
          payload: {
            cartId: 'crt_one',
            purchaseId: 'pur_two',
            reservationId: 'prv_two',
          },
        } as const);
        yield* harness.flush();
        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_7',
          contractVersion:
            promotionServiceReleaseV1.contracts.releasePromotion.version,
          serviceName: promotionServiceReleaseV1.name,
          serviceVersion: promotionServiceReleaseV1.version,
          kind: 'system',

          commandName: 'releasePromotion',
          payload: {
            id: 'prv_one',
            aggregateId: 'user_one',
            cartId: 'crt_one',
            purchaseId: 'pur_one',
          },
        } as const);

        const paid = yield* harness.systemApi.executeAggregateQuery({
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          aggregateId: 'user_one',
          query: userDb.findFirst(purchaseV1, {
            where: { id: { eq: 'pur_two' } },
          }),
        });
        const redeemed = yield* harness.systemApi.executeServiceQuery({
          serviceName: promotionServiceReleaseV1.name,
          serviceVersion: promotionServiceReleaseV1.version,
          query: promotionDb.findFirst(promotionReservationV1, {
            where: { id: { eq: 'prv_two' } },
          }),
        });
        const cart = yield* harness.systemApi.executeAggregateQuery({
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          aggregateId: 'user_one',
          query: userDb.findFirst(cartV1, { where: { id: { eq: 'crt_one' } } }),
        });
        expect(paid).toMatchObject({
          paymentState: 'paid',
          reservationId: 'prv_two',
          total: 1001,
        });
        expect(redeemed).toMatchObject({
          status: 'redeemed',
          purchaseId: 'pur_two',
        });
        expect(cart?.promotion).toBeNull();
        expect(paymentKeys).toEqual([
          'shopping:user_one:pur_one:payment',
          'shopping:user_one:pur_two:payment',
        ]);
      }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );

  it.effect(
    'keeps the committed allocation and cart locked while payment is uncertain',
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSystemHarness({
          system,
          layer: api =>
            Layer.mergeAll(
              Layer.effect(
                ShoppingProviders,
                Effect.map(ShoppingProviders, providers => ({
                  ...providers,
                  pay: () =>
                    Effect.fail(
                      sdk.makeZerospinError({
                        code: 'payment-provider-unavailable',
                        message: 'Payment outcome unavailable.',
                      }),
                    ),
                })),
              ).pipe(Layer.provide(ShoppingProvidersLive)),
              Layer.succeed(ShoppingSystemApi, Effect.succeed(api)),
            ),
        });
        const userDb = sdk.makeQueryDbVersion({
          models: userAggregateReleaseV1.models,
        });
        const promotionDb = sdk.makeQueryDbVersion({
          models: promotionServiceReleaseV1.models,
        });

        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_8',
          contractVersion:
            marketplaceServiceReleaseV1.contracts.createProduct.version,
          serviceName: marketplaceServiceReleaseV1.name,
          serviceVersion: marketplaceServiceReleaseV1.version,
          kind: 'actor',
          actorName: 'catalog',
          actorVersion: 1,
          claims: { userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_8',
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
          id: 'cmd_shopping_promotion_checkout_spec_9',
          contractVersion: userAggregateReleaseV1.contracts.addToCart.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_9',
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
          id: 'cmd_shopping_promotion_checkout_spec_10',
          contractVersion:
            userAggregateReleaseV1.contracts.applyPromotion.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_10',
          sessionName: 'shopperSession',
          pushIndex: 1,

          aggregateId: 'user_one',
          commandName: 'applyPromotion',
          payload: { cartId: 'crt_one', reservationId: 'prv_one' },
        } as const);
        yield* harness.flush();
        yield* harness.push({
          id: 'cmd_shopping_promotion_checkout_spec_11',
          contractVersion: userAggregateReleaseV1.contracts.checkout.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_11',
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
        yield* TestClock.adjust('10 minutes');
        yield* harness.flush();

        const removal = {
          id: 'cmd_shopping_promotion_checkout_spec_12',
          contractVersion:
            userAggregateReleaseV1.contracts.removePromotion.version,
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          kind: 'actor',
          actorName: 'user',
          actorVersion: 1,
          claims: { aggregateId: 'user_one', userId: 'user_one' },
          nodeId: 'node_shopping_promotion_checkout_spec_12',
          sessionName: 'shopperSession',
          pushIndex: 1,

          aggregateId: 'user_one',
          commandName: 'removePromotion',
          payload: { cartId: 'crt_one' },
        } as const;
        const removalExit = yield* Effect.exit(harness.push(removal));
        if (!Exit.isFailure(removalExit)) {
          expect.fail(
            'Expected uncertain payment to prevent promotion removal',
          );
        }
        expect(Cause.squash(removalExit.cause)).toMatchObject({
          code: 'promotion-payment-unsettled',
        });

        const wrongRelease = {
          id: 'cmd_shopping_promotion_checkout_spec_13',
          contractVersion:
            promotionServiceReleaseV1.contracts.releasePromotion.version,
          serviceName: promotionServiceReleaseV1.name,
          serviceVersion: promotionServiceReleaseV1.version,
          kind: 'system',

          commandName: 'releasePromotion',
          payload: {
            id: 'prv_one',
            aggregateId: 'user_one',
            cartId: 'crt_one',
            purchaseId: 'pur_other',
          },
        } as const;
        const releaseExit = yield* Effect.exit(harness.push(wrongRelease));
        if (!Exit.isFailure(releaseExit)) {
          expect.fail(
            'Expected another Purchase to be unable to release the allocation',
          );
        }
        expect(Cause.squash(releaseExit.cause)).toMatchObject({
          code: 'promotion-conflict',
        });

        const purchase = yield* harness.systemApi.executeAggregateQuery({
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          aggregateId: 'user_one',
          query: userDb.findFirst(purchaseV1, {
            where: { id: { eq: 'pur_one' } },
          }),
        });
        const items = yield* harness.systemApi.executeAggregateQuery({
          aggregateName: userAggregateReleaseV1.name,
          aggregateVersion: userAggregateReleaseV1.version,
          aggregateId: 'user_one',
          query: userDb.findMany(cartItemV1),
        });
        const reservation = yield* harness.systemApi.executeServiceQuery({
          serviceName: promotionServiceReleaseV1.name,
          serviceVersion: promotionServiceReleaseV1.version,
          query: promotionDb.findFirst(promotionReservationV1, {
            where: { id: { eq: 'prv_one' } },
          }),
        });
        expect(purchase).toMatchObject({
          paymentState: 'needs_reconciliation',
          paymentReference: null,
        });
        expect(items).toMatchObject([{ id: 'cit_one', quantity: 1 }]);
        expect(reservation).toMatchObject({
          status: 'committed',
          purchaseId: 'pur_one',
        });
      }).pipe(Effect.provide(sdk.NanoIdFactory)),
  );

  it.effect(
    'refuses a commitment decision for another Purchase or reservation',
    () =>
      Effect.gen(function* () {
        const { applyPurchaseQuote } = userAggregateReleaseV1.contracts;
        const payload = {
          id: 'prv_one',
          purchaseId: 'pur_one',
          cartId: 'crt_one',
          aggregateId: 'user_one',
        } as const;
        const operation =
          yield* applyPurchaseQuote.operations.commitPromotion.make({
            payload,
          });
        const { onSuccess } = operation;
        if (onSuccess === undefined)
          expect.fail('Expected a commitment continuation');
        for (const decision of [
          { purchaseId: 'pur_other', reservationId: 'prv_one' },
          { purchaseId: 'pur_one', reservationId: 'prv_other' },
        ]) {
          const continuation = yield* onSuccess.payload({
            payload,
            success: { ...decision, status: 'committed', expiresAt: 600000 },
          });
          expect(continuation).toEqual({
            purchaseId: 'pur_one',
            reservationId: 'prv_one',
            cartId: 'crt_one',
            aggregateId: 'user_one',
            committed: false,
          });
        }
      }),
  );
});
