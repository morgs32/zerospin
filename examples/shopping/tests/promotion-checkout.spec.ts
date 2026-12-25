import { describe, expect, it } from '@effect/vitest';
import * as sdk from '@zerospin/sdk';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as TestClock from 'effect/testing/TestClock';
import { vi } from 'vitest';

import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { userAggregateReleaseV1 } from '../src/zerospin/aggregates/user/userAggregateReleaseV1.ts';
import type { ShoppingProviders } from '../src/zerospin/ShoppingProviders.ts';
import { system } from '../src/zerospin/system.ts';

import {
  addToCart,
  applyPromotion,
  cartItem,
  checkout,
  createProduct,
  openCheckout,
  payLayer,
  positions,
  product,
  releasePromotion,
  removePromotion,
  reservations,
  selection,
  user,
  userDb,
} from './shopping.ts';

const catalogPosition = { id: 'cmd_create', pushIndex: 1 } as const;
const shirt = { ...product, description: 'A cotton T-shirt' };
const cart = {
  ...user,
  query: userDb.findFirst(cartV1, {
    where: { id: { eq: 'crt_one' } },
    with: { items: true, checkoutPurchase: true },
  }),
};
const purchase = { ...selection, purchaseId: 'pur_one' } as const;
const allocation = {
  id: 'prv_one',
  purchaseId: 'pur_one',
  cartId: 'crt_one',
  aggregateId: 'user_one',
} as const;
const paid = {
  key: 'shopping:user_one:pur_one:payment',
  state: 'paid',
  total: 1001,
  reference: 'payment:one',
  evidence: 'Payment confirmed',
} as const;

const charge = { purchaseId: 'pur_one', key: paid.key, total: 1001 };
const retryKey = 'shopping:user_one:pur_two:payment';
const wrongKey = 'shopping:user_other:pur_one:payment';
const checkoutHarness = Effect.gen(function* () {
  const pay = vi.fn<typeof ShoppingProviders.Service.pay>();
  const { push, flush, systemApi } = yield* makeSystemHarness({
    system,
    layer: () => payLayer(pay),
  });
  const read = Effect.all({
    cart: systemApi.executeAggregateQuery(cart),
    reservations: systemApi.executeServiceQuery(reservations),
  });
  return { push, flush, read, pay };
});

describe('Promotion checkout', () => {
  it.effect.each([
    { grant: applyPromotion, payload: selection },
    { grant: checkout, payload: { ...selection, purchaseId: 'pur_two' } },
  ])(
    '$grant.commandName cannot reuse a declined reservation but a fresh checkout succeeds',
    ({ grant, payload }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        pay.mockReturnValueOnce(
          Effect.succeed({ ...paid, state: 'declined' } as const),
        );
        pay.mockReturnValue(
          Effect.succeed({ ...paid, key: retryKey, reference: 'payment:two' }),
        );
        yield* push({ ...createProduct, ...catalogPosition, payload: shirt });
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        yield* flush();
        yield* push({ ...checkout, ...positions[3], payload: purchase });
        yield* flush();

        const declined = yield* read;
        expect(declined).toMatchObject({
          cart: {
            checkoutPurchase: {
              id: 'pur_one',
              paymentState: 'declined',
              subtotal: 2001,
              discount: 1000,
              total: 1001,
            },
            items: [{ id: 'cit_one', quantity: 1 }],
          },
          reservations: [
            { id: 'prv_one', status: 'released', purchaseId: 'pur_one' },
          ],
        });
        const refused = yield* push({
          ...grant,
          ...positions[4],
          payload,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'promotion-reservation-claimed' },
        });
        yield* flush();
        expect(yield* read).toEqual(declined);
        expect(pay).toHaveBeenCalledExactlyOnceWith(charge);

        const fresh = { ...selection, reservationId: 'prv_two' };
        yield* push({ ...applyPromotion, ...positions[5], payload: fresh });
        yield* flush();
        yield* push({
          ...checkout,
          ...positions[6],
          payload: { ...fresh, purchaseId: 'pur_two' },
        });
        yield* flush();
        yield* push({
          ...releasePromotion,
          id: 'cmd_late_release',
          payload: allocation,
        });

        const settled = yield* read;
        expect(settled.cart).toMatchObject({
          checkoutPurchase: {
            id: 'pur_two',
            paymentState: 'paid',
            reservationId: 'prv_two',
            total: 1001,
          },
          promotion: null,
          items: [],
        });
        expect(
          settled.reservations.find(row => row.id === 'prv_two'),
        ).toMatchObject({
          status: 'redeemed',
          purchaseId: 'pur_two',
        });
        expect(pay).toHaveBeenCalledTimes(2);
        expect(pay).toHaveBeenLastCalledWith({
          purchaseId: 'pur_two',
          key: retryKey,
          total: 1001,
        });
      }),
  );

  it.effect.each([
    {
      name: 'unavailable',
      result: Effect.fail(
        sdk.makeZerospinError('payment-provider-unavailable'),
      ),
      paymentState: 'needs_reconciliation',
    },
    {
      name: 'wrong key',
      result: Effect.succeed({ ...paid, key: wrongKey }),
      paymentState: 'pending',
    },
    {
      name: 'wrong total',
      result: Effect.succeed({ ...paid, total: 1000 }),
      paymentState: 'pending',
    },
  ])(
    'holds the cart and commitment past expiry when payment evidence is $name',
    ({ result, paymentState }) =>
      Effect.gen(function* () {
        const { push, flush, read, pay } = yield* checkoutHarness;
        pay.mockReturnValue(result);
        yield* push({ ...createProduct, ...catalogPosition, payload: shirt });
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        yield* flush();
        yield* push({ ...checkout, ...positions[3], payload: purchase });
        yield* flush();
        yield* TestClock.adjust('10 minutes');
        yield* flush();

        const locked = yield* read;
        expect(locked).toMatchObject({
          cart: {
            checkoutPurchase: {
              id: 'pur_one',
              paymentState,
              paymentReference: null,
            },
            promotion: { action: 'apply', reservationId: 'prv_one' },
            items: [{ id: 'cit_one', quantity: 1 }],
          },
          reservations: [
            { id: 'prv_one', status: 'committed', purchaseId: 'pur_one' },
          ],
        });
        const removal = yield* push({
          ...removePromotion,
          ...positions[4],
          payload: { cartId: 'crt_one' },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(removal)).toMatchObject({
          value: { code: 'promotion-payment-unsettled' },
        });
        yield* flush();
        expect(yield* read).toEqual(locked);
        expect(pay).toHaveBeenCalledExactlyOnceWith(charge);
      }),
  );

  const {
    applyPurchaseQuote,
    applyPromotionCommitment,
    applyPaymentObservation,
  } = userAggregateReleaseV1.contracts;
  it.effect.each([
    { field: 'purchaseId', change: { purchaseId: 'pur_other' } },
    { field: 'reservationId', change: { reservationId: 'prv_other' } },
    { field: 'status', change: { status: 'redeemed' } },
  ] as const)(
    'refuses a commitment decision with different $field',
    ({ change }) =>
      Effect.gen(function* () {
        const { onSuccess } =
          yield* applyPurchaseQuote.operations.commitPromotion.make({
            payload: allocation,
          });
        if (!onSuccess) expect.fail('Expected a commitment continuation');
        const continuation = yield* onSuccess.payload({
          payload: allocation,
          success: {
            reservationId: 'prv_one',
            purchaseId: 'pur_one',
            status: 'committed',
            expiresAt: 600000,
            ...change,
          },
        });
        expect(continuation).toEqual({
          ...purchase,
          aggregateId: 'user_one',
          committed: false,
        });
      }),
  );

  const committed = { ...purchase, aggregateId: 'user_one', committed: true };
  const release = [
    {
      operationName: 'update',
      resourceId: 'pur_one',
      body: { attributes: { paymentState: 'refused' } },
    },
    {
      operationName: 'command',
      contract: { commandName: 'releasePromotion' },
      payload: allocation,
    },
  ];
  it.effect.each([
    { name: 'settled purchase', change: { paymentState: 'paid' } },
    { name: 'missing subtotal', change: { subtotal: null } },
    { name: 'negative subtotal', change: { subtotal: -1 }, expected: release },
    { name: 'foreign aggregate', payload: { aggregateId: 'user_other' } },
    { name: 'foreign cart', payload: { cartId: 'crt_other' } },
    { name: 'foreign purchase', payload: { purchaseId: 'pur_other' } },
    { name: 'foreign reservation', payload: { reservationId: 'prv_other' } },
    {
      name: 'superseded checkout',
      change: { checkoutPurchaseId: null },
      expected: release,
    },
    {
      name: 'new selection',
      change: { reservationId: 'prv_other' },
      expected: release,
    },
    { name: 'removal', change: { action: 'remove' }, expected: release },
  ] as const)('skips payment after $name', row =>
    Effect.gen(function* () {
      const { change, payload, expected } = {
        change: {},
        payload: {},
        expected: [],
        ...row,
      };
      const { readDb } = yield* openCheckout({ subtotal: 2001, ...change });
      const { operations } = yield* applyPromotionCommitment.evaluate({
        command: {
          ...user,
          id: 'cmd_commit',
          kind: 'continuation',
          origin: 'command',
          branch: 'onSuccess',
          sourceIndex: 4,
          operationIndex: 2,
          declaration: {
            commandName: 'applyPurchaseQuote',
            operationKey: 'commitPromotion',
          },
          contractVersion: 1,
          commandName: 'applyPromotionCommitment',
          payload: { ...committed, ...payload },
        },
        db: readDb,
      });
      expect(operations).toMatchObject(expected);
    }),
  );

  const observation = {
    ...paid,
    ...charge,
    providerKey: paid.key,
    providerTotal: 1001,
  };
  it.effect.each([
    { commandName: 'applyPromotionCommitment', payload: committed },
    { commandName: 'applyPaymentObservation', payload: observation },
  ] as const)('rejects direct system invocation of $commandName', input =>
    Effect.gen(function* () {
      const { push, flush, read, pay } = yield* checkoutHarness;
      const before = yield* read;
      const refused = yield* Effect.exit(
        push({
          ...user,
          ...input,
          id: 'cmd_direct',
          kind: 'actor',
          actorName: 'system',
          actorVersion: 1,
          origin: 'system',
          contractVersion: 1,
        }),
      );
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'system-harness-command-forbidden' },
      });
      yield* flush();
      expect(yield* read).toEqual(before);
      expect(pay).not.toHaveBeenCalled();
    }),
  );

  const mismatchedEvidence =
    'The provider evidence does not match the payment request.';
  it.effect.each([
    { name: 'purchase cart', change: { purchaseCartId: 'crt_other' } },
    { name: 'superseded checkout', change: { checkoutPurchaseId: null } },
    { name: 'settled purchase', change: { paymentState: 'paid' } },
    { name: 'request key', evidence: { key: wrongKey, providerKey: wrongKey } },
    { name: 'request total', evidence: { total: 1000, providerTotal: 1000 } },
    {
      name: 'negative total',
      change: { total: -1 },
      evidence: { total: -1, providerTotal: -1 },
    },
    {
      name: 'provider key',
      message: mismatchedEvidence,
      evidence: { providerKey: wrongKey },
    },
    {
      name: 'provider total',
      message: mismatchedEvidence,
      evidence: { providerTotal: 1000 },
    },
    { name: 'missing cart line', hasCartLine: false },
    { name: 'line ID', line: { id: 'pit_other' } },
    { name: 'Product', line: { productId: 'prd_other' } },
    { name: 'quantity', line: { quantity: 2 } },
  ] as const)(
    'refuses stale payment evidence for $name without settling or redeeming',
    row =>
      Effect.gen(function* () {
        const setup = {
          change: {},
          evidence: {},
          line: {},
          hasCartLine: true,
          message:
            'Payment evidence no longer matches its current pending checkout.',
          ...row,
        };
        const { db, config, readDb } = yield* openCheckout({
          subtotal: 2001,
          total: 1001,
          paymentState: 'pending',
          ...setup.change,
        });
        const item = {
          productId: product.id,
          name: product.name,
          price: product.price,
          quantity: 1,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        } as const;
        if (setup.hasCartLine) {
          db.insert(config.schema.cartItem)
            .values({ ...item, id: 'cit_one', cartId: 'crt_one' })
            .run();
        }
        db.insert(config.schema.purchaseItem)
          .values({
            ...item,
            id: 'pit_one_one',
            purchaseId: 'pur_one',
            ...setup.line,
          })
          .run();
        const failure = yield* Effect.exit(
          applyPaymentObservation.evaluate({
            command: {
              ...user,
              id: 'cmd_payment',
              kind: 'continuation',
              origin: 'external',
              branch: 'onSuccess',
              externalOrigin: {
                parentCommandId: 'cmd_commit',
                operationIndex: 1,
              },
              contractVersion: 1,
              commandName: 'applyPaymentObservation',
              payload: { ...observation, ...setup.evidence },
            },
            db: readDb,
          }),
        );
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: {
            code: 'stale-provider-observation',
            message: setup.message,
          },
        });
      }),
  );
});
