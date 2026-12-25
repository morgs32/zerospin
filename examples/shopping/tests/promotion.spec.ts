import { describe, expect, it } from '@effect/vitest';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import { readServiceResources } from '@zerospin/system-worker/serviceProjection/readServiceResources';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as TestClock from 'effect/testing/TestClock';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { purchaseV1 } from '../src/zerospin/aggregates/user/models/purchase/PurchaseV1.ts';
import { shopperActorV1 } from '../src/zerospin/services/promotion/actors/shopperActorV1.ts';
import { reservationExpiry } from '../src/zerospin/services/promotion/promotionPolicy.ts';
import { promotionServiceReleaseV1 } from '../src/zerospin/services/promotion/promotionServiceReleaseV1.ts';
import { system } from '../src/zerospin/system.ts';

import {
  addToCart,
  applyPromotion,
  cartItem,
  positions,
  promotion,
  releasePromotion,
  removePromotion,
  reservations,
  selection,
  user,
  userDb,
} from './shopping.ts';

const service = {
  ...promotion,
  kind: 'actor',
  actorName: 'system',
  actorVersion: 1,
  origin: 'system',
  contractVersion: 1,
} as const;
const hold = {
  id: 'prv_one',
  aggregateId: 'user_one',
  cartId: 'crt_one',
} as const;
const purchase = { ...hold, purchaseId: 'pur_one' } as const;
const unclaimed = { ...hold, purchaseId: null } as const;
const reservePromotion = {
  ...service,
  commandName: 'reservePromotion',
} as const;
const commitPromotion = { ...service, commandName: 'commitPromotion' } as const;
const redeemPromotion = { ...service, commandName: 'redeemPromotion' } as const;

const shopping = Effect.gen(function* () {
  const harness = yield* makeSystemHarness({ system });
  const rows = harness.systemApi.executeServiceQuery(reservations);
  return { ...harness, rows };
});

function heldRow(index: number) {
  return {
    id: `prv_${index}`,
    aggregateId: `user_${index}`,
    cartId: `crt_${index}`,
    status: 'reserved',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    purchaseId: null,
    expiresAt: 600000,
  } as const;
}

describe('Shopping promotion reservations', () => {
  it.effect.each([1, 2])('only shows shopper %i their own reservation', index =>
    Effect.gen(function* () {
      const { db, config } = yield* openTestDb(shopperActorV1.db.models);
      db.insert(config.schema.promotionReservation)
        .values([heldRow(1), heldRow(2)])
        .run();
      const rows = yield* readServiceResources(
        db,
        promotionServiceReleaseV1,
        shopperActorV1,
        { userId: `user_${index}` },
      );
      expect(rows).toMatchObject([{ id: `prv_${index}`, status: 'reserved' }]);
    }),
  );

  const claimed = { purchaseId: 'pur_100', expiresAt: 0 } as const;
  const sameCart = { aggregateId: 'user_one', cartId: 'crt_one' } as const;
  const committed = { status: 'committed', ...claimed } as const;
  it.effect.each([
    { holds: 99, row: { expiresAt: 1 }, expected: 'denied' },
    { holds: 99, row: { expiresAt: 0 }, expected: 'reserved' },
    { holds: 99, row: committed, expected: 'denied' },
    { holds: 99, row: { status: 'redeemed', ...claimed }, expected: 'denied' },
    { holds: 99, row: { status: 'released' }, expected: 'reserved' },
    {
      holds: 99,
      row: { status: 'denied', expiresAt: null },
      expected: 'reserved',
    },
    { holds: 0, row: { ...sameCart, ...committed }, expected: 'denied' },
    { holds: 0, row: { ...sameCart, expiresAt: 0 }, expected: 'reserved' },
    { holds: 0, row: { aggregateId: 'user_one' }, expected: 'reserved' },
  ] as const)(
    '$holds other holds plus $row make the next reservation $expected',
    ({ holds, row, expected }) =>
      Effect.gen(function* () {
        const { db, config, readDb } = yield* openTestDb(
          promotionServiceReleaseV1.models,
        );
        db.insert(config.schema.promotionReservation)
          .values([
            ...Array.from({ length: holds }, (_, index) => heldRow(index)),
            { ...heldRow(100), ...row },
          ])
          .run();
        const { result, operations } =
          yield* promotionServiceReleaseV1.contracts.reservePromotion.evaluate({
            db: readDb,
            claims: null,
            command: { ...reservePromotion, id: 'cmd_reserve', payload: hold },
          });
        expect(result).toMatchObject({
          status: expected,
          reservationId: 'prv_one',
          purchaseId: null,
        });
        expect(operations).toMatchObject([
          {
            operationName: 'create',
            resourceId: 'prv_one',
            body: { attributes: { status: expected } },
          },
        ]);
      }),
  );

  const expireReservation = {
    ...promotion,
    kind: 'agent',
    agentName: 'reservations',
    agentVersion: 1,
    pushIndex: 1,
    contractVersion: 1,
    commandName: 'expireReservation',
  } as const;
  const expiry = { resourceId: 'prv_one', dueAt: 600000 };
  const refusal = {
    grant: expireReservation,
    code: 'promotion-reservation-not-releasable',
    now: 600000,
  };

  // 1. Drain past expiry. 2. Submit the same payload at the next Agent position.
  it.effect('releases once on a late drain using the original deadline', () =>
    Effect.gen(function* () {
      const { push, rows, flush } = yield* shopping;
      yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });

      // 1. Only the original 600000 ms deadline can match this reservation.
      yield* TestClock.adjust('11 minutes');
      yield* flush();
      const released = yield* rows;
      expect(released).toMatchObject([
        { ...unclaimed, status: 'released', expiresAt: 600000 },
      ]);

      // 2. Position 2 is available only if the two drains admitted one expiry.
      yield* flush();
      const repeated = yield* Effect.exit(
        push({
          ...expireReservation,
          id: 'cmd_repeat',
          pushIndex: 2,
          payload: expiry,
        }),
      );
      expect(Exit.findErrorOption(repeated)).toMatchObject({
        value: { code: refusal.code },
      });
      expect(yield* rows).toEqual(released);
    }),
  );

  it('has no expiry for a purchased reservation still marked reserved', () => {
    expect(
      reservationExpiry({
        status: 'reserved',
        purchaseId: purchase.purchaseId,
        expiresAt: expiry.dueAt,
      }),
    ).toBeNull();
  });

  // 1. Capture expiry. 2. Change eligibility. 3. Deliver the original expiry late.
  it.effect.each([
    { grant: commitPromotion, payload: purchase, status: 'committed' },
    { grant: releasePromotion, payload: unclaimed, status: 'released' },
  ])(
    'refuses a delayed expiry after the reservation was $status',
    ({ grant, payload, status }) =>
      Effect.gen(function* () {
        const { push, rows, flush } = yield* shopping;

        // 1. Capture the deadline returned by reservePromotion.
        const reserved = yield* push({
          ...reservePromotion,
          id: 'cmd_hold',
          payload: hold,
        });
        const original = {
          resourceId: reserved.reservationId,
          dueAt: reserved.expiresAt,
        };
        expect(original).toEqual(expiry);

        // 2. Commit or release one millisecond before expiry.
        yield* TestClock.adjust(599999);
        yield* push({ ...grant, id: 'cmd_decide', payload });
        yield* flush();
        const before = yield* rows;
        expect(before).toMatchObject([
          { ...payload, status, expiresAt: 600000 },
        ]);

        // 3. Drain past expiry. Cancellation leaves position 1 free for late delivery.
        yield* TestClock.adjust(2);
        yield* flush();
        const refused = yield* Effect.exit(
          push({ ...expireReservation, id: 'cmd_due', payload: original }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: refusal.code },
        });
        yield* flush();
        expect(yield* rows).toEqual(before);
      }),
  );

  const owners = [
    { field: 'aggregateId', value: 'user_other' },
    { field: 'cartId', value: 'crt_other' },
  ];
  const conflicts = [...owners, { field: 'purchaseId', value: 'pur_other' }];
  const purchases = [...conflicts, { field: 'id', value: 'prv_missing' }];
  const releases = [...conflicts, { field: 'purchaseId', value: null }];
  describe.each([
    { grant: reservePromotion, payload: hold, changes: owners },
    { grant: commitPromotion, payload: purchase, changes: purchases },
    { grant: redeemPromotion, payload: purchase, changes: purchases },
    { grant: releasePromotion, payload: purchase, changes: releases },
  ])('$grant.commandName', ({ grant, payload, changes }) => {
    it.effect.each([...changes])(
      'refuses a conflicting $field ($value) without changing the allocation',
      ({ field, value }) =>
        Effect.gen(function* () {
          const { push, rows } = yield* shopping;
          yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });
          yield* push({
            ...commitPromotion,
            id: 'cmd_lock',
            payload: purchase,
          });
          yield* TestClock.adjust('10 minutes');
          const before = yield* rows;
          expect(before).toMatchObject([{ ...purchase, status: 'committed' }]);
          const failure = yield* push({
            ...grant,
            id: 'cmd_conflict',
            payload: { ...payload, [field]: value },
          }).pipe(Effect.exit);
          expect(Exit.findErrorOption(failure)).toMatchObject({
            value: { code: 'promotion-conflict' },
          });
          expect(yield* rows).toEqual(before);
        }),
    );
  });

  it.effect(
    'keeps a cancelled reservation retired when reserve and commit arrive later',
    () =>
      Effect.gen(function* () {
        const { push, systemApi, flush, rows } = yield* shopping;
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        const cancellation = yield* push({
          ...removePromotion,
          ...positions[3],
          payload: { cartId: 'crt_one' },
        });
        expect(cancellation).toEqual({
          reservationId: 'prv_one',
          purchaseId: null,
        });
        expect(yield* rows).toEqual([]);

        // Deliver Remove's release before draining Apply's queued reserve.
        yield* push({
          ...releasePromotion,
          id: 'cmd_free',
          payload: unclaimed,
        });
        const before = yield* rows;
        expect(before).toMatchObject([
          { ...hold, status: 'released', purchaseId: null, expiresAt: null },
        ]);
        yield* flush();
        const failure = yield* Effect.exit(
          push({ ...commitPromotion, id: 'cmd_commit', payload: purchase }),
        );
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code: 'promotion-conflict' },
        });
        expect(yield* rows).toEqual(before);
        const cart = yield* systemApi.executeAggregateQuery({
          ...user,
          query: userDb.findFirst(cartV1, { where: { id: { eq: 'crt_one' } } }),
        });
        expect(cart?.promotion).toEqual({
          reservationId: 'prv_one',
          action: 'remove',
        });
        expect(
          yield* systemApi.executeAggregateQuery({
            ...user,
            query: userDb.findMany(purchaseV1),
          }),
        ).toEqual([]);
      }),
  );

  it.effect(
    'retires a denied ID and expires both shoppers’ active holds together',
    () =>
      Effect.gen(function* () {
        const { push, flush, rows } = yield* shopping;
        const duplicate = { ...hold, id: 'prv_duplicate' };
        yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });
        const denied = yield* push({
          ...reservePromotion,
          id: 'cmd_dup',
          payload: duplicate,
        });
        expect(denied).toEqual({
          reservationId: 'prv_duplicate',
          status: 'denied',
          purchaseId: null,
          expiresAt: null,
        });
        yield* push({
          ...releasePromotion,
          id: 'cmd_free',
          payload: unclaimed,
        });
        const before = yield* rows;
        const retired = yield* push({
          ...reservePromotion,
          id: 'cmd_retry',
          payload: duplicate,
        });
        expect(retired).toEqual(denied);
        expect(yield* rows).toEqual(before);
        for (const payload of [
          { ...hold, id: 'prv_new' },
          { ...hold, id: 'prv_other', aggregateId: 'user_two' },
        ]) {
          const active = yield* push({
            ...reservePromotion,
            id: `cmd_${payload.id}`,
            payload,
          });
          expect(active).toMatchObject({
            status: 'reserved',
            expiresAt: 600000,
          });
        }
        yield* TestClock.adjust('10 minutes');
        yield* flush();
        const expired = yield* rows;
        expect(
          Object.fromEntries(expired.map(row => [row.id, row.status])),
        ).toEqual({
          prv_new: 'released',
          prv_one: 'released',
          prv_other: 'released',
          prv_duplicate: 'denied',
        });
      }),
  );

  it.effect.each([
    { grant: redeemPromotion, status: 'redeemed', late: releasePromotion },
    { grant: releasePromotion, status: 'released', late: redeemPromotion },
  ])(
    'stays $status through expiry, retry and late $late.commandName',
    ({ grant, status, late }) =>
      Effect.gen(function* () {
        const { push, flush, rows } = yield* shopping;
        yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });
        yield* push({ ...commitPromotion, id: 'cmd_lock', payload: purchase });
        const decision = yield* push({
          ...grant,
          id: 'cmd_decide',
          payload: purchase,
        });
        expect(decision).toMatchObject({ status, purchaseId: 'pur_one' });
        const before = yield* rows;
        expect(before).toMatchObject([{ ...purchase, status }]);
        yield* TestClock.adjust('10 minutes');
        yield* flush();
        const retry = yield* push({
          ...grant,
          id: 'cmd_retry',
          payload: purchase,
        });
        expect(retry).toEqual(decision);
        const failure = yield* Effect.exit(
          push({ ...late, id: 'cmd_late', payload: purchase }),
        );
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code: 'promotion-conflict' },
        });
        expect(yield* rows).toEqual(before);
      }),
  );

  it.effect.each([
    { name: 'early expiry', ...refusal, now: 599999, payload: expiry },
    {
      name: 'stale expiry',
      ...refusal,
      payload: { ...expiry, dueAt: 599999 },
    },
    {
      name: 'unknown reservation',
      ...refusal,
      payload: { ...expiry, resourceId: 'prv_missing' },
    },
    {
      name: 'commit at expiry',
      now: 600000,
      grant: commitPromotion,
      code: 'promotion-conflict',
      payload: purchase,
    },
  ])('refuses $name before the Agent drains', ({ now, grant, code, payload }) =>
    Effect.gen(function* () {
      const { push, rows } = yield* shopping;
      yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });
      const before = yield* rows;
      yield* TestClock.adjust(now);
      const failure = yield* push({ ...grant, id: 'cmd_due', payload }).pipe(
        Effect.exit,
      );
      expect(Exit.findErrorOption(failure)).toMatchObject({ value: { code } });
      expect(yield* rows).toEqual(before);
    }),
  );
});
