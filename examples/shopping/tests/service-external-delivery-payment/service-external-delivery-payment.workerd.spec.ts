import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getServiceVersionRepo } from '@zerospin/system-worker/ServiceVersionRepo/getServiceVersionRepo';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset, runDurableObjectAlarm } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { beforeEach, expect, vi } from 'vitest';

import { testIn } from '../../../../packages/system-worker/tests/workerdProject.ts';

import { marketplaceV1 } from './marketplaceV1.ts';
import { system } from './system.ts';

const release = { serviceName: 'marketplace', serviceVersion: 1 };
const rebuiltRelease = { ...release, serviceVersion: 2 };
const db = makeQueryDbVersion({ models: marketplaceV1.models });
const { order, promotionReservation } = db.models;
const it = testIn('service-external-delivery-payment');
const deadlineTest = testIn('shopping-reservation-deadline');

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

it('commits and cancels the Marketplace expiry occurrence with the hold', async () => {
  const systemId = getInstanceSystemId();
  const api = getNativeSystemApi(systemId);
  const repo = await Effect.runPromise(
    getServiceVersionRepo({ key: { ...release, systemId } }),
  );
  const payload = {
    userId: 'user_cancel',
    cartId: 'crt_cancel',
    reservationId: 'prv_cancel',
    promotion: 'half-off',
  } as const;
  const reserved = await Effect.runPromise(
    api.executeServiceCommand(marketplaceV1, {
      contractName: 'reservePromotion',
      payload,
    }),
  );
  if (reserved._tag !== 'Success') {
    expect.fail('Expected a Marketplace reservation');
  }
  const hold = Schema.decodeUnknownSync(
    Schema.Struct({
      status: Schema.Literal('reserved'),
      expiresAt: Schema.Int,
    }),
  )(reserved.success);
  const timers = async () =>
    (
      await Effect.runPromise(
        readRpcEnvelope(
          await repo.getRepoTableRows({ tableName: 'commandSchedules' }),
        ),
      )
    ).rows;
  expect(await timers()).toMatchObject([
    {
      key: 'expiry/prv_cancel',
      sourceIndex: 1,
      dueAt: hold.expiresAt,
    },
  ]);
  expect(
    await Effect.runPromise(
      api.executeServiceCommand(marketplaceV1, {
        contractName: 'releasePromotion',
        payload,
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(await timers()).toEqual([]);
});

deadlineTest(
  'expires the Marketplace hold once at its persisted deadline',
  async () => {
    const systemId = getInstanceSystemId();
    const api = getNativeSystemApi(systemId);
    const localRepo = env.SERVICE_VERSION_REPO.getByName(
      `svr_${systemId}/${release.serviceName}/${release.serviceVersion}`,
    );
    const repo = Effect.runSync(
      getServiceVersionRepo({ key: { ...release, systemId } }),
    );
    const chain = Effect.runSync(
      getServiceChain({ key: { systemId, serviceName: release.serviceName } }),
    );
    let now = Date.UTC(2099, 0, 1);
    using _clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const payload = {
      userId: 'user_expiry',
      cartId: 'crt_expiry',
      reservationId: 'prv_expiry',
      promotion: 'half-off',
    } as const;
    const reserved = await Effect.runPromise(
      api.executeServiceCommand(marketplaceV1, {
        contractName: 'reservePromotion',
        payload,
      }),
    );
    if (reserved._tag !== 'Success') {
      expect.fail('Expected a Marketplace reservation');
    }
    const hold = Schema.decodeUnknownSync(
      Schema.Struct({
        status: Schema.Literal('reserved'),
        expiresAt: Schema.Int,
      }),
    )(reserved.success);
    const occurrence = { key: 'expiry/prv_expiry', sourceIndex: 1 };
    const pending = async () =>
      (
        await Effect.runPromise(
          readRpcEnvelope(
            await repo.getRepoTableRows({ tableName: 'commandSchedules' }),
          ),
        )
      ).rows;
    const admission = async () =>
      (await chain.readScheduledCommandAdmission(occurrence)).result;
    const reservations = () =>
      Effect.runPromise(
        api.executeServiceQuery({
          ...release,
          query: db.findMany(promotionReservation),
        }),
      );

    expect(await pending()).toMatchObject([
      { ...occurrence, dueAt: hold.expiresAt },
    ]);
    now = hold.expiresAt - 1;
    expect(await runDurableObjectAlarm(localRepo)).toBe(true);
    expect(await admission()).toEqual({ _tag: 'Success', success: null });
    expect(await reservations()).toMatchObject([
      { id: payload.reservationId, status: 'reserved' },
    ]);

    now = hold.expiresAt;
    expect(await runDurableObjectAlarm(localRepo)).toBe(true);
    const admitted = await admission();
    expect(admitted).toMatchObject({
      _tag: 'Success',
      success: { ownerIndex: 2 },
    });
    await expect
      .poll(
        async () => (await chain.getServiceCommand({ serviceIndex: 2 })).result,
        { timeout: 10_000 },
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          origin: 'scheduled',
          schedule: occurrence,
          serviceVersion: 1,
          commandName: 'expireReservation',
          outcome: { _tag: 'Success' },
        },
      });
    expect(await reservations()).toMatchObject([
      {
        id: payload.reservationId,
        status: 'expired',
        expiresAt: hold.expiresAt,
      },
    ]);

    await runDurableObjectAlarm(localRepo);
    expect(await pending()).toEqual([]);
    expect(await admission()).toEqual(admitted);
    expect((await chain.getServiceCommand({ serviceIndex: 3 })).result).toEqual(
      {
        _tag: 'Success',
        success: null,
      },
    );
  },
);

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
