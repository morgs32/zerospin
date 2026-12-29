import { describe, expect, it } from '@effect/vitest';
import { makeAggregatePendingReader } from '@zerospin/browser/sessionReplica/makeAggregatePendingReader';
import { makeAggregateReplicaReceiver } from '@zerospin/browser/sessionReplica/makeAggregateReplicaReceiver';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import { makeAggregateSessionSpec } from '@zerospin/core/aggregateSession/make/makeAggregateSessionSpec';
import { stageAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { resolveSessionFailure } from '@zerospin/core/contracts/failureCodec';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import { MonotonicFactory } from '@zerospin/core/services/MonotonicFactory';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { encodeError, makeZerospinError } from '@zerospin/error';
import { makeTelemetryCollector, TelemetryCollector } from '@zerospin/logger';
import { CuidFactory, primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';

import {
  allocation,
  baseline,
  changedBinding,
  failure,
  incrementContract,
  invalidSnapshots,
  member,
  memberClaims,
  models,
  observeReplica,
  openReplicaDb,
  resolution,
  snapshot,
} from './replicaFixture.ts';

const increment = makeContract({
  definition: defineAggregateContract('increment'),
  ...incrementContract,
});
const release = makeAggregate({
  definition: defineAggregate({ name: 'account' }),
  version: 1,
  models,

  actors: {
    system: makeActor({
      definition: defineAggregateActor({ name: 'system' }),
      version: 1,
      db: makeQueryDbVersion({ models }),
      selections: {},
      contracts: { increment },
    }),
  },
});
const definition = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  ...member,
  aggregateName: release.name,
  aggregateVersion: release.version,
  models,
  contracts: release.contracts,
});
const claims = { ...memberClaims, projection: {}, aggregateId: 'account' };
const initial: Extract<IAggregateNodeDelivery, { _tag: 'Snapshot' }> = {
  ...snapshot,
  identity: {
    ...snapshot.identity,
    aggregateName: release.name,
    aggregateVersion: release.version,
    aggregateId: 'account',
    claims: structuredClone(claims),
  },
  state: { ...snapshot.state, authentication: 'remembered' },
  metadata: { ...snapshot.metadata, aggregateId: 'account', aggregateIndex: 0 },
};
const { identity, metadata, state } = initial;
const command = { contractName: 'increment', contract: increment, payload: {} };
const final = {
  ...initial,
  nodeIndex: 2,
  pushIndex: 1,
  outcomeIndex: 1,
  metadata: {
    ...metadata,
    aggregateIndex: 1,
    dispositionChainHash: '1'.repeat(64),
    admittedThroughPushIndex: 1,
  },
  commandCoverage: [
    { ...allocation, resolution: { ...resolution, aggregateIndex: 1 } },
  ],
};

function openFixture() {
  return Effect.gen(function* () {
    const { dbConfig, db } = yield* openReplicaDb(
      aggregateSessionRepoDbConfig.tables,
    );
    const replica = {
      definition,
      models,
      dbConfig,
      db,
      lock: makeAggregateSessionSpec(definition).aggregateSessionLock,
      readPending: makeAggregatePendingReader({ db }),
    };
    const readStorage = () => ({
      commands: db.select().from(dbConfig.schema.commands).all(),
      metadata: db.select().from(dbConfig.schema.sessionMetadata).all(),
      resources: db.select().from(models.counter.drizzleSchema).all(),
    });
    const context = Context.make(CuidFactory, () =>
      Effect.succeed('owned'),
    ).pipe(
      Context.add(MonotonicFactory, () => Effect.succeed('mono')),
      Context.add(TelemetryCollector, makeTelemetryCollector()),
    );
    const execution = {
      runSync: Effect.runSyncWith(context),
      runPromise: Effect.runPromiseWith(context),
    };
    const session = makeAggregateSession({
      sessionDefinition: definition,
      execution,
      onTerminalFailure: (): void => owned.controller.abort(),
    });
    const attach = Effect.gen(function* () {
      const observed = observeReplica({
        pendingCount: () => replica.readPending(true).length,
        reportFailure: session.reportFailure,
        recognizeFailure: (name, failure) =>
          execution.runSync(resolveSessionFailure(definition, name, failure)),
      });
      const receiver = yield* makeAggregateReplicaReceiver({
        session,
        replica,
        execution,
        boundClaims: claims,
        ...observed.bindings,
      });
      return { ...observed, receiver };
    });
    const owned = yield* attach;
    return {
      ...owned,
      attach,
      db,
      readStorage,
      session,
      getState: session.store.getState,
      execution,
    };
  });
}

describe('Aggregate browser replica', () => {
  const conflict = 'session-snapshot-identity-conflict';
  for (const [field, changed, code] of [
    ...invalidSnapshots(initial),
    [
      'aggregateName',
      { identity: { ...identity, aggregateName: 'other' } },
      conflict,
    ],
    [
      'aggregateVersion',
      { identity: { ...identity, aggregateVersion: 2 } },
      conflict,
    ],
    [
      'aggregateId',
      { identity: { ...identity, aggregateId: 'other' } },
      conflict,
    ],
    [
      'aggregateIndex',
      { metadata: { ...metadata, aggregateIndex: null } },
      'node-execution-checkpoint-invalid',
    ],
  ] as const) {
    it.effect(
      `rejects ${field} before publishing claims or installing a view`,
      () =>
        Effect.gen(function* () {
          const {
            receiver,
            readStorage,
            getState,
            authenticated,
            reports,
            outbox,
          } = yield* openFixture();
          const before = readStorage();
          const store = getState();
          const input = Object.assign(structuredClone(initial), changed);
          expect(() => receiver.view(input)).toThrow(
            expect.objectContaining({ code }),
          );
          expect(readStorage()).toEqual(before);
          expect(getState()).toBe(store);
          expect([authenticated, reports, outbox]).toEqual([[], [], []]);
        }),
    );
  }

  it.effect('admits renewed expiry and keeps the verified identity', () =>
    Effect.gen(function* () {
      const { receiver, session } = yield* openFixture();
      const renewed = { ...claims, expiresAt: 2_000_000_000_000 };
      receiver.view({ ...initial, identity: { ...identity, claims: renewed } });
      expect(session.identity).toEqual(claims.identity);
      Object.assign(session.identity, { userId: 'changed' });
      expect(session.identity).toEqual(claims.identity);
      expect(() =>
        receiver.view({
          ...initial,
          identity: {
            ...identity,
            claims: { ...renewed, identity: { userId: 'other' } },
          },
        }),
      ).toThrow(expect.objectContaining({ code: conflict }));
      expect(session.identity).toEqual(claims.identity);
    }),
  );

  it.effect.each(changedBinding)(
    'isolates callback mutations and rejects a new $field',
    ({ changed }) =>
      Effect.gen(function* () {
        const {
          receiver,
          readStorage,
          getState,
          authenticated,
          hooks,
          reports,
          outbox,
        } = yield* openFixture();
        hooks.claims = admitted =>
          Object.assign(admitted, { identity: { userId: 'callback-only' } });
        receiver.view(initial);
        expect(identity.claims).toEqual(claims);
        expect(getState().initialized?.claims).toEqual(claims);
        expect(receiver.getIdentity().claims).toEqual(claims);
        const before = readStorage();
        const store = getState();
        expect(() =>
          receiver.view({
            ...initial,
            identity: { ...identity, ...changed },
            resources: [{ ...baseline, amount: 999 }],
          }),
        ).toThrow(expect.objectContaining({ code: conflict }));
        expect(readStorage()).toEqual(before);
        expect(getState()).toBe(store);
        expect(authenticated).toEqual([claims]);
        expect(outbox).toEqual(['wake']);
        expect(reports).toEqual([]);
      }),
  );

  it.effect('keeps the local view available on a pre-admission rejection', () =>
    Effect.gen(function* () {
      const { receiver, originatingCommands, getState, reports, controller } =
        yield* openFixture();
      receiver.view(initial);
      const submission = { sessionId: 'sesn_owned', sessionIndex: 1 } as const;
      originatingCommands.set(sessionSubmissionKey(submission), 'increment');
      const failure = yield* encodeError(
        makeZerospinError('node-push-blocked'),
      );
      receiver.state({
        ...state,
        synchronization: 'blocked',
        blockedWork: true,
        admissionRejection: {
          ...submission,
          commandName: 'increment',
          failure,
        },
        failure,
      });
      expect(getState().status).toBe('ready');
      expect(getState().initialized).not.toBeNull();
      expect(getState().nodeState?.admissionRejection).toBeNull();
      expect(controller.signal.aborted).toBe(false);
      expect(reports).toMatchObject([
        { origin: 'command', error: { code: 'node-push-blocked' } },
      ]);
      expect(originatingCommands.size).toBe(0);
    }),
  );

  // 1. Repair in place. 2. Replace a producer with settled and pending work.
  it.effect(
    'preserves pending work on repair and waits for replacement readiness before reopening',
    () =>
      Effect.gen(function* () {
        const {
          session,
          receiver,
          db,
          execution,
          getState,
          readStorage,
          originatingCommands,
          reports,
        } = yield* openFixture();
        receiver.view(initial);
        const staged = execution.runSync(
          stageAggregateSessionCommandTx(db, {
            ...command,
            initialized: getState().initialized!,
          }),
        );
        const key = sessionSubmissionKey(staged);
        originatingCommands.set(key, 'increment');
        // 1 — Keep this producer and its original command.
        const originals = readStorage().commands;
        yield* Effect.promise(() => receiver.reset({ preservePending: true }));
        expect(receiver.readSubscriptionRows()).toEqual(originals);
        expect(getState().initialized).toBeNull();
        const unavailable = expect.objectContaining({
          code: 'session-not-initialized',
        });
        expect(() => session.identity).toThrow(unavailable);
        expect(() => session.aggregateId).toThrow(unavailable);
        receiver.view(initial);
        receiver.attachmentReady();
        expect(session.identity).toEqual(claims.identity);
        expect(session.aggregateId).toBe('account');
        expect(readStorage().commands).toEqual(originals);
        expect(originatingCommands.get(key)).toBe('increment');
        expect(reports).toEqual([]);
        receiver.recoveryWarning({
          error: new Error('Unreadable local history'),
        });
        expect(getState()).toMatchObject({
          status: 'ready',
          failure: { code: 'node-recovery-work-unconfirmed' },
        });
        expect(reports).toMatchObject([{ origin: 'recovery' }]);

        // 2 — Settle one command and leave another pending before replacement.
        receiver.view(final);
        const pending = execution.runSync(
          stageAggregateSessionCommandTx(db, {
            ...command,
            initialized: getState().initialized!,
          }),
        );
        originatingCommands.set(sessionSubmissionKey(pending), 'increment');
        const previous = readStorage();
        expect(previous.commands).toMatchObject([
          { sessionIndex: 1, aggregateIndex: 1 },
          { sessionIndex: 2, aggregateIndex: null },
        ]);
        yield* Effect.promise(() => receiver.reset({ preservePending: false }));
        expect(receiver.readSubscriptionRows()).toEqual([]);
        expect(readStorage()).toEqual(previous);
        expect(originatingCommands.size).toBe(0);
        receiver.view({
          ...initial,
          metadata: { ...metadata, nodeId: 'node_replacement' },
          state: { ...state, synchronization: 'offline' },
        });
        expect(getState().initialized).toBeNull();
        expect(readStorage()).toMatchObject({
          commands: [],
          metadata: [{ aggregateIndex: 0, afterNodeIndex: 0 }],
          resources: [{ amount: 0 }],
        });
        receiver.attachmentReady();
        expect(getState().initialized).not.toBeNull();
        expect(getState()).toMatchObject({
          status: 'ready',
          aggregateIndex: 0,
          nodeState: { nodeId: 'node_replacement', synchronization: 'offline' },
        });
      }),
  );

  // 1. Settle and replay an owned failure. 2. Settle an inherited command.
  it.effect(
    'reports a private failure once after commit and skips an inherited command',
    () =>
      Effect.gen(function* () {
        const {
          receiver,
          db,
          execution,
          getState,
          readStorage,
          originatingCommands,
          reports,
          hooks,
        } = yield* openFixture();
        receiver.view(initial);
        const staged = execution.runSync(
          stageAggregateSessionCommandTx(db, {
            ...command,
            initialized: getState().initialized!,
          }),
        );
        originatingCommands.set(sessionSubmissionKey(staged), 'increment');
        const [original] = readStorage().commands;
        // 1 — The failure callback must observe committed state.
        hooks.report = () => {
          // Opening a transaction proves the installer has committed.
          db.run(sql`BEGIN IMMEDIATE`);
          db.run(sql`ROLLBACK`);
          const committed = readStorage();
          expect(committed.commands).toEqual([
            {
              ...original,
              nodeId: 'node_replica',
              nodeIndex: 1,
              pushIndex: 1,
              aggregateIndex: 1,
              inverseOperations: null,
              failure: JSON.stringify(failure),
            },
          ]);
          expect(committed.metadata).toMatchObject([
            { aggregateIndex: 1, afterNodeIndex: 2 },
          ]);
          expect(committed.resources).toMatchObject([{ amount: 0 }]);
          expect(getState()).toMatchObject({
            status: 'ready',
            aggregateIndex: 1,
            nodeState: { outcomeIndex: 1 },
          });
        };
        receiver.view(final);
        expect(reports).toMatchObject([
          { origin: 'command', error: { code: failure.code } },
        ]);
        expect(originatingCommands.size).toBe(0);
        const settled = readStorage();
        receiver.view(final);
        expect(readStorage()).toEqual(settled);
        expect(reports).toHaveLength(1);

        // 2 — Only the originating lifetime owns a report.
        const inherited = execution.runSync(
          stageAggregateSessionCommandTx(db, {
            ...command,
            initialized: getState().initialized!,
          }),
        );
        receiver.view({
          ...initial,
          nodeIndex: 4,
          pushIndex: 2,
          outcomeIndex: 2,
          metadata: {
            ...metadata,
            aggregateIndex: 2,
            dispositionChainHash: '2'.repeat(64),
            admittedThroughPushIndex: 2,
          },
          commandCoverage: [
            {
              ...allocation,
              sessionIndex: inherited.sessionIndex,
              nodeIndex: 3,
              pushIndex: 2,
              resolution: { ...resolution, aggregateIndex: 2 },
            },
          ],
        });
        expect(reports).toHaveLength(1);
        expect(readStorage().commands).toMatchObject([
          { aggregateIndex: 1 },
          {
            sessionIndex: inherited.sessionIndex,
            aggregateIndex: 2,
            inverseOperations: null,
          },
        ]);
      }),
  );

  // 1. Retire during claims publication. 2. Deliver late work after replacement.
  it.effect(
    'blocks installation on retirement in the claims callback and fences stale handlers',
    () =>
      Effect.gen(function* () {
        const {
          receiver,
          db,
          execution,
          getState,
          readStorage,
          originatingCommands,
          controller,
          reports,
          hooks,
          outbox,
          authenticated,
          attach,
        } = yield* openFixture();
        receiver.view(initial);
        const staged = execution.runSync(
          stageAggregateSessionCommandTx(db, {
            ...command,
            initialized: getState().initialized!,
          }),
        );
        const key = sessionSubmissionKey(staged);
        originatingCommands.set(key, 'increment');
        // 1 — Terminate between validation and installation.
        hooks.claims = () => controller.abort();
        const before = readStorage();
        const store = getState();
        receiver.view({
          ...initial,
          nodeIndex: 1,
          metadata: {
            ...metadata,
            aggregateIndex: 1,
            dispositionChainHash: '1'.repeat(64),
          },
          resources: [{ ...baseline, amount: 5 }],
        });
        expect(controller.signal.aborted).toBe(true);
        expect(readStorage()).toEqual(before);
        expect(getState()).toBe(store);
        expect(outbox).toEqual(['wake']);
        expect(reports).toEqual([]);

        // 2 — Observe the new replica while invoking retired handlers.
        const replacement = yield* attach;
        replacement.receiver.view({
          ...initial,
          resources: [{ ...baseline, amount: 7 }],
          identity: { ...identity, definitionHash: 'replacement' },
          metadata: { ...metadata, nodeId: 'node_replacement' },
        });
        const replaced = readStorage();
        const replacedStore = getState();
        expect(replaced.resources).toMatchObject([{ amount: 8 }]);
        yield* Effect.promise(() => receiver.reset());
        receiver.view({
          ...initial,
          nodeIndex: 2,
          metadata: {
            ...metadata,
            aggregateIndex: 2,
            dispositionChainHash: '2'.repeat(64),
          },
          resources: [{ ...baseline, amount: 999 }],
        });
        receiver.state({ ...state, blockedWork: true });
        receiver.attachmentReady();
        expect(readStorage()).toEqual(replaced);
        expect(getState()).toBe(replacedStore);
        expect(authenticated).toEqual([claims, claims]);
        expect(originatingCommands.get(key)).toBe('increment');
        expect(outbox).toEqual(['wake']);
        expect(replacement.outbox).toEqual(['wake']);
        expect(reports).toEqual([]);
      }),
  );
});
