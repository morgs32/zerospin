import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { beforeEach, expect, it } from 'vitest';

import { marketplaceV1 } from './marketplaceV1.ts';
import { system } from './system.ts';

const release = { serviceName: 'marketplace', serviceVersion: 1 };
const rebuiltRelease = { ...release, serviceVersion: 2 };
const db = makeQueryDbVersion({ models: marketplaceV1.models });
const { order, promotionReservation } = db.models;

beforeEach(async () => {
  await reset();
  const catalog = env.SYSTEM_REPO.getByName('system');
  await Effect.runPromise(
    readRpcEnvelope(
      await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
    ),
  );
  await Effect.runPromise(readRpcEnvelope(await catalog.initialize()));
});

it.each([
  {
    scenario: 'paid',
    providerControl: null,
    paymentState: 'paid',
    reservationStatus: 'redeemed',
    charges: 1,
  },
  {
    scenario: 'declined',
    providerControl: 'decline-payment',
    paymentState: 'declined',
    reservationStatus: 'released',
    charges: 0,
  },
  {
    scenario: 'reply lost after the provider charged',
    providerControl: 'lose-payment-reply',
    paymentState: 'reconciliation-required',
    reservationStatus: 'committed',
    charges: 1,
  },
  {
    scenario: 'the provider request failed before charging',
    providerControl: 'fail-payment-request',
    paymentState: 'reconciliation-required',
    reservationStatus: 'committed',
    charges: 0,
  },
] as const)(
  'records Marketplace payment when $scenario',
  async ({ providerControl, paymentState, reservationStatus, charges }) => {
    const bucket = env.PINNED_PROVIDER;
    if (providerControl !== null) await bucket.put(providerControl, '');

    const api = getNativeSystemApi(getInstanceSystemId());
    const create = await Effect.runPromise(
      api.executeServiceCommand(marketplaceV1, {
        contractName: 'createProduct',
        payload: {
          id: 'prd_payment_case',
          name: 'Backpack',
          description: 'Canvas',
          price: 10_000,
        },
      }),
    );
    expect(create._tag).toBe('Success');

    const submission = {
      userId: 'user_payment_case',
      cartId: 'crt_payment_case',
      submissionId: 'csb_payment_case',
      items: [
        {
          cartItemId: 'cit_payment_case',
          productId: 'prd_payment_case',
          quantity: 1,
        },
      ],
      promotion: { promotion: 'half-off', reservationId: null },
      maximumTotal: 5_000,
    } as const;
    const place = await Effect.runPromise(
      api.executeServiceCommand(marketplaceV1, {
        contractName: 'placeOrder',
        payload: submission,
      }),
    );
    expect(place._tag).toBe('Success');

    const orders = () =>
      Effect.runPromise(
        api.executeServiceQuery({ ...release, query: db.findMany(order) }),
      );
    await expect
      .poll(orders, { timeout: 5_000 })
      .toMatchObject([{ paymentState, total: 5_000 }]);
    const [placedOrder] = await orders();
    if (!placedOrder) expect.fail('Missing Marketplace order');
    const request = { key: placedOrder.paymentKey, total: 5_000 };
    expect(placedOrder).toMatchObject({
      paymentEvidence:
        paymentState === 'reconciliation-required'
          ? null
          : { ...request, state: paymentState },
      declineId: paymentState === 'declined' ? expect.any(String) : null,
    });

    expect(
      await Effect.runPromise(
        api.executeServiceQuery({
          ...release,
          query: db.findMany(promotionReservation),
        }),
      ),
    ).toMatchObject([
      { id: placedOrder.reservationId, status: reservationStatus },
    ]);

    const duplicate = await Effect.runPromise(
      api.executeServiceCommand(marketplaceV1, {
        contractName: 'placeOrder',
        payload: submission,
      }),
    );
    expect(duplicate).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'checkout-submission-conflict' },
    });
    expect(await orders()).toEqual([placedOrder]);

    // The rebuilt release replays payment settlement from retained observations.
    await expect
      .poll(
        () =>
          Effect.runPromise(
            api.executeServiceQuery({
              ...rebuiltRelease,
              query: db.findMany(order),
            }),
          ),
        { timeout: 5_000 },
      )
      .toMatchObject([
        {
          id: placedOrder.id,
          paymentKey: request.key,
          paymentState,
          paymentEvidence: placedOrder.paymentEvidence,
          declineId: placedOrder.declineId,
        },
      ]);
    expect(
      await Effect.runPromise(
        api.executeServiceQuery({
          ...rebuiltRelease,
          query: db.findMany(promotionReservation),
        }),
      ),
    ).toMatchObject([
      { id: placedOrder.reservationId, status: reservationStatus },
    ]);

    const calls = (await bucket.list({ prefix: 'payment-call/' })).objects;
    expect(calls).toHaveLength(1);
    expect(await (await bucket.get(calls[0]!.key))?.json()).toEqual(request);
    const ledger = (await bucket.list({ prefix: 'payment-charge/' })).objects;
    expect(ledger.map(entry => entry.key)).toEqual(
      charges === 1 ? ['payment-charge/' + request.key] : [],
    );
  },
);
