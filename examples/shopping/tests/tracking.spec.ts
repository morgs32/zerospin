import { describe, expect, it } from '@effect/vitest';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import { vi } from 'vitest';

import { orderV1 } from '../src/zerospin/services/marketplace/models/order/OrderV1.ts';
import type { PaymentEvidence } from '../src/zerospin/ShoppingEvidence.ts';
import { ShoppingProviders } from '../src/zerospin/ShoppingProviders.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';
import { system } from '../src/zerospin/system.ts';

import {
  createProduct,
  marketplace,
  marketplaceDb,
  product,
  user,
} from './shopping.ts';

const placeOrder = { ...createProduct, commandName: 'placeOrder' } as const;
const createTrackingLabel = {
  ...createProduct,
  commandName: 'createTrackingLabel',
} as const;
const updateTrackingInfo = {
  ...createProduct,
  commandName: 'updateTrackingInfo',
} as const;
const purchase = {
  userId: user.aggregateId,
  cartId: 'crt_tracking',
  submissionId: 'csb_tracking',
  items: [{ cartItemId: 'cit_tracking', productId: product.id, quantity: 1 }],
  promotion: null,
  maximumTotal: product.price,
} as const;

const trackingHarness = Effect.fn('trackingHarness')(function* (
  props: {
    observePayment?: (
      evidence: typeof PaymentEvidence.Type,
    ) => typeof PaymentEvidence.Type;
  } = {},
) {
  const { observePayment = evidence => evidence } = props;
  const providers = yield* Effect.provide(
    ShoppingProviders,
    ShoppingProvidersLive,
  );
  const createLabel = vi.fn(providers.createLabel);
  const refresh = vi.fn(providers.refresh);
  const harness = yield* makeSystemHarness({
    system,
    layer: () =>
      Layer.succeed(ShoppingProviders, {
        createLabel,
        refresh,
        pay: request => providers.pay(request).pipe(Effect.map(observePayment)),
      }),
  });
  const orders = harness.systemApi.executeServiceQuery({
    ...marketplace,
    query: marketplaceDb.findMany(orderV1),
  });
  return { ...harness, orders, createLabel, refresh };
});

describe('Marketplace tracking', () => {
  it.effect(
    'starts tracking only after payment commits and dispatches each request once',
    () =>
      Effect.gen(function* () {
        const { push, flush, orders, createLabel, refresh } =
          yield* trackingHarness();
        yield* push({
          ...createProduct,
          id: 'cmd_product',
          payload: { ...product, description: 'Cotton' },
        });
        yield* push({ ...placeOrder, id: 'cmd_place', payload: purchase });
        const [pending] = yield* orders;
        if (!pending) expect.fail('Placement did not create an Order.');
        const payload = { orderId: pending.id };
        expect(pending.paymentState).toBe('pending');
        const refusal = yield* Effect.exit(
          push({ ...createTrackingLabel, id: 'cmd_unpaid_label', payload }),
        );
        expect(Exit.findErrorOption(refusal)).toMatchObject({
          value: { code: 'order-not-paid' },
        });
        expect(yield* orders).toEqual([pending]);

        yield* flush();
        expect(yield* orders).toMatchObject([
          { paymentState: 'paid', labelState: 'none' },
        ]);
        expect(createLabel).not.toHaveBeenCalled();
        yield* push({ ...createTrackingLabel, id: 'cmd_label', payload });
        yield* push({
          ...createTrackingLabel,
          id: 'cmd_duplicate_label',
          payload,
        });
        expect(yield* orders).toMatchObject([{ labelState: 'requested' }]);
        expect(createLabel).not.toHaveBeenCalled();
        yield* flush();

        const labelKey = `shopping:${pending.id}:label`;
        expect(createLabel).toHaveBeenCalledExactlyOnceWith({ key: labelKey });
        expect(yield* orders).toMatchObject([
          {
            labelState: 'ready',
            labelReference: `label:${labelKey}`,
            trackingNumber: `DEMO-${labelKey}`,
            trackingStatus: 'pre_transit',
          },
        ]);
        yield* push({ ...updateTrackingInfo, id: 'cmd_refresh', payload });
        yield* push({
          ...updateTrackingInfo,
          id: 'cmd_duplicate_refresh',
          payload,
        });
        yield* flush();
        expect(refresh).toHaveBeenCalledExactlyOnceWith({
          key: `shopping:${pending.id}:refresh:1`,
          labelReference: `label:${labelKey}`,
          sequence: 1,
        });
        expect(yield* orders).toMatchObject([
          {
            trackingStatus: 'in_transit',
            trackingRefreshPending: false,
            trackingRefreshSequence: 1,
          },
        ]);
      }),
  );

  it.effect.each([
    { name: 'a definitive decline', state: 'declined', adjustment: 0 },
    {
      name: 'a paid response for the wrong amount',
      state: 'paid',
      adjustment: 1,
    },
  ] as const)('rejects tracking after $name', ({ state, adjustment }) =>
    Effect.gen(function* () {
      const { push, flush, orders, createLabel } = yield* trackingHarness({
        observePayment: evidence => ({
          ...evidence,
          state,
          total: evidence.total + adjustment,
        }),
      });
      yield* push({
        ...createProduct,
        id: 'cmd_product',
        payload: { ...product, description: 'Cotton' },
      });
      yield* push({ ...placeOrder, id: 'cmd_place', payload: purchase });
      yield* flush();
      const [unpaid] = yield* orders;
      if (!unpaid) expect.fail('Placement did not create an Order.');
      const refusal = yield* Effect.exit(
        push({
          ...createTrackingLabel,
          id: 'cmd_unpaid_label',
          payload: { orderId: unpaid.id },
        }),
      );
      expect(Exit.findErrorOption(refusal)).toMatchObject({
        value: { code: 'order-not-paid' },
      });
      yield* flush();
      expect(yield* orders).toEqual([unpaid]);
      expect(createLabel).not.toHaveBeenCalled();
    }),
  );
});
