import { expect, it } from '@effect/vitest';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeIdSchema } from '@zerospin/core/models/make/makeIdSchema';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { makeSessionAccessCheck } from '@zerospin/owner-release-worker/AggregateVersionRepo/makeSessionAccessCheck';
import { replayCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/replayCommands/replayCommand';
import { env } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { afterAll, vi } from 'vitest';

import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { applySessionAccessTx } from '../../src/AggregateChain/applySessionAccessTx.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { AggregateProjectionReposLive } from '../../src/repoServices/AggregateProjectionReposLive.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { changeAggregateReservationV1 } from '../declarations/contracts/aggregate/changeAggregateReservationV1.ts';
import { agentReservationV1 as agentReservation } from '../declarations/models/agentReservationV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const isReservationId = Schema.is(makeIdSchema(agentReservation));
const checked = vi.fn((_userId: string): Effect.Effect<void> => Effect.void);
const organization = makeAggregateRelease(
  { name: 'organization' },
  {
    version: 1,
    actors: {},
    api: {
      accessSince: {
        input: Schema.Struct({ userId: Schema.String }),
        execute: () => Effect.succeed(new Date(200)),
      },
    },
  },
);
const holder = makeAggregateActorRelease(
  { name: 'holder' },
  {
    version: 1,
    db: makeQueryDbVersion({ models: { agentReservation } }),
    authentication: viewerV1.authentication,
    exposedModels: {},
    selections: {},
    contracts: {},
    sessionAccess: {
      aggregateApis: { directory: organization },
      check: Effect.fn(function* (props) {
        const {
          db,
          userId,
          aggregateApis: { directory },
        } = props;
        const remote = directory('team').accessSince({ userId });
        if (!isReservationId(userId)) return null;
        const row = yield* db.findFirst(agentReservation, {
          where: { id: { eq: userId } },
        });
        yield* checked(userId);
        if (row?.expiresAt === 0) return yield* remote;
        return row?.createdAt ?? null;
      }),
    },
  },
);
const first = makeAggregateRelease(accountAggregate, {
  version: 1,
  actors: { holder },
  models: { agentReservation },
  system: { changeAggregateReservation: changeAggregateReservationV1 },
});
const second = makeAggregateRelease(accountAggregate, {
  version: 2,
  rebuildFrom: first,
  actors: { holder },
  models: { agentReservation },
  system: { changeAggregateReservation: changeAggregateReservationV1 },
});
const system = makeSystem({
  name: 'cached-access',
  aggregates: {
    account: { releases: { 1: first, 2: second } },
    organization: { releases: { 1: organization } },
  },
  services: {},
});

const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const services = Layer.merge(
  AggregateProjectionReposLive,
  Layer.effectContext(managedRuntime.contextEffect),
);
Object.assign(env, {
  AGGREGATE_VERSION_CHAIN: {
    getByName: () => ({
      getEvaluatedCommand: async () => ({
        result: { _tag: 'Success', success: null },
        telemetry: emptyTelemetryBatch(),
      }),
    }),
  },
});

const key = {
  systemId: 'sys_test',
  aggregateName: 'account',
  aggregateVersion: 2,
  aggregateId: 'acc_test',
};
const bob = { actorName: 'holder', userId: 'arv_bob' };
const reservationChange = {
  kind: 'system',
  aggregateName: 'account',
  aggregateId: key.aggregateId,
  aggregateVersion: 1,
  commandName: 'changeAggregateReservation',
  contractVersion: 1,
  outcome: {
    result: { _tag: 'Success', success: null },
    finalizedAt: new Date(100),
  },
} as const;
const grantBob = {
  ...reservationChange,
  id: 'cmd_bob',
  aggregateIndex: 1,
  payload: JSON.stringify({
    action: 'create',
    reservationId: bob.userId,
    expiresAt: 500,
  }),
} as const;
const expireBob = {
  ...reservationChange,
  id: 'cmd_expire',
  payload: JSON.stringify({
    action: 'update',
    reservationId: bob.userId,
    expiresAt: 0,
  }),
} as const;
const activate = Effect.gen(function* () {
  const db = yield* makeProvisionedInMemorySqljsDb({
    dbConfig: makeResourceDbConfig({
      models: { agentReservation },
      otherTables: aggregateVersionRepoDbConfig.tables,
    }),
  });
  const activation = {
    db,
    aggregateRelease: second,
    aggregateId: key.aggregateId,
  };
  const replay = {
    db,
    key,
    source: 'pull',
    execution: yield* Semaphore.make(1),
    commitWithRecovery: <A, E, R>(tx: Effect.Effect<A, E, R>) => tx,
  } as const;
  checked.mockClear();
  return { db, replay, activation, check: makeSessionAccessCheck(activation) };
});

// 1. Catch up through a missing row's insertion. 2. Commit Carol's change
// and roll back Bob's. 3. Evict and reopen above a later finalized prefix.
it.effect(
  'invalidates only matching committed decisions and preserves the grant across eviction',
  () =>
    Effect.gen(function* () {
      const { db, replay, activation, check } = yield* activate;
      // 1. A committed V1 command discards V2's cached miss without running the callback.
      expect(yield* check(bob)).toBeNull();
      expect(yield* check(bob)).toBeNull();
      yield* replayCommand({ ...replay, command: grantBob });
      expect(checked).toHaveBeenCalledTimes(1);
      const since = yield* check(bob);
      expect(since).toEqual(new Date(100));
      expect(yield* check(bob)).toEqual(since);
      expect(checked).toHaveBeenCalledTimes(2);

      const chain = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateChainDbConfig,
      });
      chain
        .insert(aggregateChainDbConfig.schema.commandProgress)
        .values({
          singleton: 1,
          aggregateName: key.aggregateName,
          admittedThroughIndex: 2,
          finalizedThroughIndex: 1,
          compactedThroughIndex: 0,
        })
        .run();
      const opened = yield* applySessionAccessTx(chain, {
        ...bob,
        accessSince: since,
        expectedGrantId: null,
        freshOpen: true,
      });
      expect(opened).toMatchObject({
        grantId: expect.any(String),
        startedAt: 1,
      });

      // 2. Carol's commit and Bob's rolled-back update leave Bob's grant intact.
      yield* replayCommand({
        ...replay,
        command: {
          ...reservationChange,
          id: 'cmd_carol',
          aggregateIndex: 2,
          payload: JSON.stringify({
            action: 'create',
            reservationId: 'arv_carol',
            expiresAt: 500,
          }),
        },
      });
      expect(yield* check(bob)).toEqual(since);
      db.run(sql`CREATE TRIGGER abort_replay BEFORE INSERT ON aggregateVersionChainOutbox
      BEGIN SELECT RAISE(ABORT, 'abort replay'); END`);
      const updateBob = replayCommand({
        ...replay,
        command: { ...expireBob, aggregateIndex: 3 },
      });
      expect((yield* Effect.exit(updateBob))._tag).toBe('Failure');
      db.run(sql`DROP TRIGGER abort_replay`);
      expect(yield* check(bob)).toEqual(since);
      expect(checked).toHaveBeenCalledTimes(2);

      // 3. A new activation checks again while AggregateChain retains its grant.
      chain
        .update(aggregateChainDbConfig.schema.commandProgress)
        .set({ finalizedThroughIndex: 2 })
        .run();
      const reopened = yield* makeSessionAccessCheck(activation)(bob);
      expect(checked).toHaveBeenCalledTimes(3);
      expect(reopened).not.toBe(since);
      expect(
        yield* applySessionAccessTx(chain, {
          ...bob,
          accessSince: reopened,
          expectedGrantId: opened!.grantId,
          freshOpen: true,
        }),
      ).toEqual(opened);
    }).pipe(Effect.provide(services)),
);

// 1. Reuse a local decision. 2. Switch to the provider and retry after an outage.
it.effect(
  'only an executed provider read prevents reuse, including after an outage',
  () =>
    Effect.gen(function* () {
      const { replay, check } = yield* activate;
      const accessSince = vi.fn(async () => ({
        result: { _tag: 'Success', success: new Date(200) },
      }));
      const getNamedAggregateApi = vi.fn(async () => ({
        accessSince,
        [Symbol.dispose]: vi.fn(),
      }));
      Object.assign(env, { INSTANCE_ROUTER: { getNamedAggregateApi } });
      // 1. Constructing the provider read still allows local reuse.
      yield* replayCommand({ ...replay, command: grantBob });
      expect(yield* check(bob)).toEqual(new Date(100));
      expect(yield* check(bob)).toEqual(new Date(100));
      expect(checked).toHaveBeenCalledTimes(1);
      expect(getNamedAggregateApi).not.toHaveBeenCalled();

      // 2. Neither an outage nor a successful provider read is cached.
      yield* replayCommand({
        ...replay,
        command: { ...expireBob, aggregateIndex: 2 },
      });
      expect(checked).toHaveBeenCalledTimes(1);
      getNamedAggregateApi.mockRejectedValueOnce(new Error('offline'));
      expect(yield* Effect.exit(check(bob))).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            { _tag: 'Fail', error: { code: 'session-access-unavailable' } },
          ],
        },
      });
      expect(yield* check(bob)).toEqual(new Date(200));
      expect(yield* check(bob)).toEqual(new Date(200));
      expect(accessSince).toHaveBeenCalledTimes(2);
      expect(checked).toHaveBeenCalledTimes(4);
    }).pipe(Effect.provide(services)),
);

// 1. Pause a miss. 2. Commit the grant. 3. Resume the stale check.
it.effect(
  'a decision suspended after a local read cannot repopulate the cache after a matching commit',
  () =>
    Effect.gen(function* () {
      const { replay, check } = yield* activate;
      const read = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      checked.mockReturnValueOnce(
        Deferred.succeed(read, undefined).pipe(
          Effect.andThen(Deferred.await(resume)),
        ),
      );
      // 1. Wait until the check has read the missing row.
      const pending = yield* Effect.forkChild(check(bob));
      yield* Deferred.await(read);
      // 2. Cache the grant before the first check finishes.
      yield* replayCommand({ ...replay, command: grantBob });
      expect(yield* check(bob)).toEqual(new Date(100));
      // 3. The old result must leave the new decision intact.
      yield* Deferred.succeed(resume, undefined);
      expect(yield* Fiber.join(pending)).toBeNull();
      expect(yield* check(bob)).toEqual(new Date(100));
      expect(checked).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(services)),
);
