import { expect, it } from '@effect/vitest';
import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeIdSchema } from '@zerospin/core/models/make/makeIdSchema';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { emptyTelemetryBatch } from '@zerospin/logger';
import {
  decodeSessionAccess,
  evaluateSessionAccess,
} from '@zerospin/owner-release-worker/AggregateVersionRepo/checkSessionAccess/checkSessionAccess';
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

import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { AggregateProjectionReposLive } from '../../src/repoServices/AggregateProjectionReposLive.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { changeAggregateReservationV1 } from '../declarations/contracts/aggregate/changeAggregateReservationV1.ts';
import { agentReservationV1 as agentReservation } from '../declarations/models/agentReservationV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const isReservationId = Schema.is(makeIdSchema(agentReservation));
const checked = vi.fn((_userId: string): Effect.Effect<void> => Effect.void);
const organization = makeAggregate({
  definition: { name: 'organization' },
  version: 1,
  actors: {},
  api: {
    isMember: {
      input: Schema.Struct({ userId: Schema.String }),
      execute: () => Effect.succeed(true),
    },
  },
});
const holder = makeActor({
  definition: defineAggregateActor({ name: 'holder' }),
  version: 1,
  db: makeQueryDbVersion({ models: { agentReservation } }),
  authentication: viewerV1.authentication,
  exposedModels: {},
  session: {},
  selections: {},
  contracts: {},
  aggregateApis: { directory: organization },
  authorize: props =>
    Effect.gen(function* () {
      const {
        db,
        identity: { userId },
        aggregateApis: { directory },
      } = props;
      const remote = directory('team').isMember({ userId });
      if (!isReservationId(userId)) return yield* new ActorAccessDenied();
      const row = yield* db.findFirst(agentReservation, {
        where: { id: { eq: userId } },
      });
      yield* checked(userId);
      if (!row || (row.expiresAt === 0 && !(yield* remote))) {
        return yield* new ActorAccessDenied();
      }
    }),
});
const systemDb = makeQueryDbVersion({ models: { agentReservation } });
const first = makeAggregate({
  definition: accountAggregate,
  version: 1,
  actors: {
    system: makeActor({
      definition: defineAggregateActor({ name: 'system' }),
      version: 1,
      db: systemDb,
      selections: {
        agentReservation: systemDb.findMany(systemDb.models.agentReservation),
      },
      contracts: { changeAggregateReservation: changeAggregateReservationV1 },
    }),
    holder,
  },
  models: { agentReservation },
});
const second = upgradeAggregate({
  version: 2,
  rebuildFrom: first,
  actors: {
    system: upgradeActor({
      from: first.actors.system,
      version: 2,
      contracts: { changeAggregateReservation: changeAggregateReservationV1 },
    }),
    holder,
  },
  models: { agentReservation },
});
const system = makeSystem({
  name: 'actor-access',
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
const bob = {
  actorName: 'holder',
  origin: 'session' as const,
  claims: {
    aggregateId: key.aggregateId,
    identity: { userId: 'arv_bob' },
    claims: {},
    projection: {},
    identityBindings: {},
  },
};
const reservationChange = {
  kind: 'actor',
  origin: 'system',
  actorName: 'system',
  actorVersion: 1,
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
    reservationId: bob.claims.identity.userId,
    expiresAt: 500,
  }),
} as const;
const expireBob = {
  ...reservationChange,
  id: 'cmd_expire',
  payload: JSON.stringify({
    action: 'update',
    reservationId: bob.claims.identity.userId,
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
  const check = (subject: typeof bob) =>
    decodeSessionAccess({ ...activation, subject }).pipe(
      Effect.flatMap(decoded =>
        evaluateSessionAccess({ db, subject: decoded }),
      ),
    );
  return { db, replay, activation, check };
});

// 1. Catch up through a missing row's insertion. 2. Commit Carol's change
// and roll back Bob's. 3. Check Bob again after a rollback.
it.effect(
  'evaluates the committed membership on every attempt, including after a rollback',
  () =>
    Effect.gen(function* () {
      const { db, replay, activation, check } = yield* activate;
      // 1. A committed V1 command changes V2 membership without running the callback.
      expect(yield* check(bob)).toBe(false);
      expect(yield* check(bob)).toBe(false);
      yield* replayCommand({ ...replay, command: grantBob });
      expect(checked).toHaveBeenCalledTimes(2);
      expect(yield* check(bob)).toBe(true);
      expect(yield* check(bob)).toBe(true);
      expect(checked).toHaveBeenCalledTimes(4);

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
      expect(yield* check(bob)).toBe(true);
      db.run(sql`CREATE TRIGGER abort_replay BEFORE INSERT ON aggregateVersionChainOutbox
      BEGIN SELECT RAISE(ABORT, 'abort replay'); END`);
      const updateBob = replayCommand({
        ...replay,
        command: { ...expireBob, aggregateIndex: 3 },
      });
      expect((yield* Effect.exit(updateBob))._tag).toBe('Failure');
      db.run(sql`DROP TRIGGER abort_replay`);
      expect(yield* check(bob)).toBe(true);
      expect(checked).toHaveBeenCalledTimes(6);

      // 3. A new activation reads the same committed state.
      const subject = yield* decodeSessionAccess({
        ...activation,
        subject: bob,
      });
      expect(yield* evaluateSessionAccess({ db, subject })).toBe(true);
      expect(checked).toHaveBeenCalledTimes(7);
    }).pipe(Effect.provide(services)),
);

// 1. Use local membership. 2. Switch to the provider and retry after an outage.
it.effect(
  'runs remote reads only when needed and retries an unavailable dependency',
  () =>
    Effect.gen(function* () {
      const { replay, check } = yield* activate;
      const readNamedAggregateApi = vi.fn(async () => ({
        result: { _tag: 'Success', success: true },
      }));
      Object.assign(env, { INSTANCE_ROUTER: { readNamedAggregateApi } });
      // 1. Constructing the provider read does not contact the provider.
      yield* replayCommand({ ...replay, command: grantBob });
      expect(yield* check(bob)).toBe(true);
      expect(yield* check(bob)).toBe(true);
      expect(checked).toHaveBeenCalledTimes(2);
      expect(readNamedAggregateApi).not.toHaveBeenCalled();

      // 2. Neither an outage nor a successful provider read is cached.
      yield* replayCommand({
        ...replay,
        command: { ...expireBob, aggregateIndex: 2 },
      });
      expect(checked).toHaveBeenCalledTimes(2);
      readNamedAggregateApi.mockRejectedValueOnce(new Error('offline'));
      expect(yield* Effect.exit(check(bob))).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            { _tag: 'Fail', error: { code: 'session-access-unavailable' } },
          ],
        },
      });
      expect(yield* check(bob)).toBe(true);
      expect(yield* check(bob)).toBe(true);
      expect(readNamedAggregateApi).toHaveBeenCalledTimes(3);
      expect(checked).toHaveBeenCalledTimes(5);
    }).pipe(Effect.provide(services)),
);

// 1. Pause a miss. 2. Commit the grant. 3. Resume the stale check.
it.effect(
  'rechecks a local membership change after a suspended policy read completes',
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
      // 2. Observe the grant before the first check finishes.
      yield* replayCommand({ ...replay, command: grantBob });
      expect(yield* check(bob)).toBe(true);
      // 3. The old result must leave the new decision intact.
      yield* Deferred.succeed(resume, undefined);
      expect(yield* Fiber.join(pending)).toBe(false);
      expect(yield* check(bob)).toBe(true);
      expect(checked).toHaveBeenCalledTimes(3);
    }).pipe(Effect.provide(services)),
);
