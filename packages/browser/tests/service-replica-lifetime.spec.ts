import { describe, expect, it } from '@effect/vitest';
import { makeSessionLifecycle } from '@zerospin/browser/makeSessionLifecycle';
import { makeSessionFailureObserver } from '@zerospin/browser/Node/makeSessionFailureObserver';
import { makeOutboxSubscriber } from '@zerospin/browser/outbox/makeOutboxSubscriber';
import { makeServiceReplicaReceiver } from '@zerospin/browser/sessionReplica/makeServiceReplicaReceiver';
import { makeStagedCommandJournal } from '@zerospin/browser/stagedCommandJournal/makeStagedCommandJournal';
import {
  recoverStagedCommands,
  type IStagedCommandRecovery,
} from '@zerospin/browser/stagedCommandJournal/recoverStagedCommands';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import type { IServiceNodeDelivery } from '@zerospin/core/Node/types';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { ServiceNodeCommandSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import { makeServiceSession } from '@zerospin/core/serviceSession/make/makeServiceSession';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLockKey } from '@zerospin/core/serviceSession/make/makeServiceSessionLockKey';
import { makeServiceSessionSpec } from '@zerospin/core/serviceSession/make/makeServiceSessionSpec';
import { serviceSessionRepoTables } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { stageServiceSessionCommandTx } from '@zerospin/core/serviceSession/stageServiceSessionCommandTx';
import type { ISessionFailureReport } from '@zerospin/core/sessionFailure/types';
import { recognizeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

const counter = makeModelVersion(
  defineModel({ name: 'counter', abbreviation: 'cnt' }),
  {
    version: 1,
    attributes: { amount: primitives.integer() },
    indexes: [],
  },
);
const models = { counter };
const increment = makeServiceContractRelease(
  defineServiceContract('increment'),
  {
    version: 1,
    payload: {},
    result: Schema.Number,
    models: {
      counter: {
        model: models.counter,
        fields: ['createdAt', 'updatedAt', 'amount'],
      },
    },
    operations: { update: counter.operations.update },
    program: Effect.fn('increment.program')(function* ({ db, operations }) {
      const row = yield* db.findFirst(counter, {
        where: { id: { eq: 'cnt_shared' } },
      });
      if (row === undefined) {
        throw new Error('Missing seeded counter');
      }
      yield* operations.update({
        resourceId: row.id,
        attributes: { amount: row.amount + 1 },
      });
      return row.amount + 1;
    }),
  },
);
const release = makeServiceRelease(defineService({ name: 'replica' }), {
  version: 1,
  models,
  system: { increment },
});
const definition = makeServiceSessionDefinition({
  systemName: 'replica',
  serviceName: release.name,
  serviceVersion: release.version,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'member',
  claimsSchema: Schema.Struct({
    memberId: Schema.String,
    authorization: Schema.Struct({ role: Schema.String }),
  }),
  models: release.models,
  contracts: release.contracts,
});
const claims = { memberId: 'member', authorization: { role: 'reader' } };
const first = {
  modelName: 'counter',
  version: 1,
  id: 'cnt_shared',
  amount: 0,
  createdAt: new Date('2026-10-26T00:00:00.000Z'),
  updatedAt: new Date('2026-10-26T00:00:00.000Z'),
};
const initial: Extract<IServiceNodeDelivery, { _tag: 'Snapshot' }> = {
  _tag: 'Snapshot',
  generation: 0,
  identity: {
    apiUrl: 'https://replica.example',
    publishableKey: 'pub_replica',
    systemName: 'replica',
    serviceName: 'replica',
    serviceVersion: 1,
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'member',
    claims,
    definitionHash: 'replica',
  },
  state: {
    localAvailability: 'available',
    authentication: 'verified',
    synchronization: 'online',
    blockedWork: false,
    admissionRejection: null,
    failure: null,
  },
  metadata: {
    nodeId: 'node_replica',
    sessionKey: 'replica',
    admittedThroughPushIndex: 0,
    serviceIndex: 0,
    dispositionChainHash: '0'.repeat(64),
    pushPaused: false,
  },
  nodeIndex: 0,
  pushIndex: 0,
  outcomeIndex: 0,
  resources: [first],
  commandCoverage: [],
};
const failure = {
  _tag: 'ZerospinError' as const,
  code: 'private-command-denied',
  message: 'Only this originating command reports this failure',
  status: 403,
  extra: { reason: 'private' },
};

/** Provision the same table declaration used by openServiceReplica, on scoped test SQLite. */
function openReplica() {
  return Effect.gen(function* () {
    const opened = yield* openTestDb(models);
    const dbConfig = makeResourceDbConfig({
      models,
      otherTables: serviceSessionRepoTables,
    });
    const db = makeSqliteDrizzle(opened.db.$client, dbConfig);
    yield* provisionDb({ db, definition: dbConfig.definition });
    const lock = makeServiceSessionSpec(definition).serviceSessionLock;
    const serviceSessionLockKey = yield* makeServiceSessionLockKey(lock);
    return {
      definition,
      models,
      lock,
      dbConfig,
      db,
      serviceSessionLockKey,
      readPending: () => db.select().from(dbConfig.schema.commands).all(),
    };
  });
}

type IReplica = Effect.Success<ReturnType<typeof openReplica>>;
type IResolution = NonNullable<
  IServiceNodeDelivery['commandCoverage'][number]['resolution']
>;

/** Use the real session store/reporter and native lifetime execution; only handoff transport is observed. */
function openReceiver(
  replica: IReplica,
  current: () => boolean,
  onAuthenticatedClaims: (
    admittedClaims: Readonly<Record<string, unknown>>,
  ) => void,
  recovery?: IStagedCommandRecovery<
    typeof ServiceNodeCommandSchema.Type,
    IResolution
  >,
) {
  return Effect.gen(function* () {
    let lifecycle: ReturnType<typeof makeSessionLifecycle<unknown, never>>;
    const session = makeServiceSession<
      typeof definition,
      typeof models,
      unknown
    >({
      sessionDefinition: definition,
      models,
      onTerminalFailure: () => lifecycle.retire(),
      execution: {
        runSync: program => lifecycle.runSync(program),
        runPromise: (program, options) =>
          lifecycle.runPromise(program, options),
      },
    });
    lifecycle = makeSessionLifecycle<unknown, never>({
      layer: undefined,
      infrastructure: Layer.empty,
      store: session.store,
      reportFailure: session.reportFailure,
      telemetryCollector: session.store.getState().telemetryCollector,
      onDispose: () => session.release(),
    });
    yield* Effect.addFinalizer(() => Effect.promise(() => lifecycle.dispose()));
    const originatingCommands = new Map<string, string>();
    const reports: ISessionFailureReport[] = [];
    const committedAtReport: unknown[] = [];
    const installed: number[] = [];
    const outbox = { installed, wake: 0, reset: 0 };
    const observer = makeSessionFailureObserver({
      isCurrent: current,
      originatingCommands,
      recognizeFailure: (_commandName, retainedFailure) =>
        recognizeZerospinError(Schema.Never, retainedFailure),
      reportFailure: report => {
        // A separate transaction starts only after installation has committed.
        replica.db.run(sql`BEGIN IMMEDIATE`);
        replica.db.run(sql`ROLLBACK`);
        committedAtReport.push({
          commands: replica.db
            .select()
            .from(replica.dbConfig.schema.commands)
            .all(),
          resources: replica.db.select().from(counter.drizzleSchema).all(),
          serviceIndex: session.store.getState().initialized?.serviceIndex,
        });
        reports.push(report);
        session.reportFailure(report);
      },
    });
    const receiver = yield* makeServiceReplicaReceiver<typeof definition>({
      session,
      sessionId: 'sesn_replica',
      replica,
      execution: lifecycle,
      stagedCommandOutbox: {
        pendingCount: () => 0,
        installed: index => {
          installed.push(index);
        },
        wake: () => {
          outbox.wake += 1;
        },
        reset: () => {
          outbox.reset += 1;
        },
      },
      originatingCommands,
      recovery,
      observer,
      current,
      boundClaims: claims,
      onAuthenticatedClaims,
    });
    const readStorage = () => ({
      commands: replica.db
        .select()
        .from(replica.dbConfig.schema.commands)
        .all(),
      metadata: replica.db
        .select()
        .from(replica.dbConfig.schema.serviceSessionMetadata)
        .all(),
      resources: replica.db.select().from(counter.drizzleSchema).all(),
    });
    const readDomainState = () => {
      const state = session.store.getState();
      return {
        status: state.status,
        initialized: state.initialized,
        nodeState: state.nodeState,
        failure: state.failure,
      };
    };
    return {
      receiver,
      session,
      lifecycle,
      originatingCommands,
      reports,
      committedAtReport,
      outbox,
      readStorage,
      readDomainState,
    };
  });
}

describe('Service browser admitted claims, notifications and replica lifetime', () => {
  /*
   * 1. Stage two edits and install only the first allocation.
   * 2. Recover an older Session's original while the second edit is pending.
   * 3. Reject a gap and an invalid resource without retiring either original.
   * 4. Retry both allocations with a valid resource and retire both journal entries.
   */
  it.effect(
    'keeps live and recovered originals through a gap and a failed Service installation',
    () =>
      Effect.gen(function* () {
        const entries = new Map<string, string>();
        vi.stubGlobal('localStorage', {
          get length() {
            return entries.size;
          },
          key: (index: number) => [...entries.keys()][index] ?? null,
          getItem: (key: string) => entries.get(key) ?? null,
          setItem: (key: string, value: string) => entries.set(key, value),
          removeItem: (key: string) => entries.delete(key),
        });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            vi.unstubAllGlobals();
          }),
        );
        const sessionId = 'sesn_replica' as const;
        const decode = Schema.decodeUnknownSync(ServiceNodeCommandSchema);
        const journal = makeStagedCommandJournal({
          prefix: 'service',
          identityKey: initial.metadata.sessionKey,
          nodeId: initial.metadata.nodeId,
          decode,
        });
        const subscriber = makeOutboxSubscriber({
          schema: ServiceNodeCommandSchema,
          check: () => {},
          receive: async () => {},
        });
        const recovery = recoverStagedCommands({
          prefix: 'service',
          sessionId,
          identityKey: () => initial.metadata.sessionKey,
          decode,
          resolutionIndex: (resolution: IResolution) => resolution.serviceIndex,
          attachment: () => ({
            subscriber: async () => subscriber,
            isCurrent: () => true,
          }),
          isActive: () => true,
          originating: () => {},
        });
        const replica = yield* openReplica();
        const { receiver, lifecycle, readStorage, outbox } =
          yield* openReceiver(
            replica,
            () => true,
            () => {},
            recovery,
          );

        // 1 — The second increment remains visible through optimistic replay.
        receiver.view(initial);
        for (let index = 1; index <= 2; index++) {
          lifecycle.runSync(
            stageServiceSessionCommandTx({
              sessionId,
              db: replica.db,
              definition,
              contract: increment,
              payload: {},
              claims,
              onCommandStaged: receiver.getOnCommandStaged(),
            }),
          );
        }
        const allocation = {
          sessionId,
          sessionIndex: 1,
          commandName: 'increment',
          nodeId: 'node_replica',
          nodeIndex: 1,
          pushIndex: 1,
          resolution: null,
        };
        receiver.view({
          ...initial,
          nodeIndex: 2,
          pushIndex: 1,
          resources: [{ ...first, amount: 1 }],
          commandCoverage: [
            allocation,
            {
              ...allocation,
              sessionIndex: 2,
              nodeId: null,
              nodeIndex: null,
              pushIndex: null,
            },
          ],
        });
        const before = readStorage();
        expect(before).toMatchObject({
          resources: [{ amount: 2 }],
          commands: [
            { nodeIndex: 1, pushIndex: 1 },
            { nodeIndex: null, pushIndex: null },
          ],
        });
        expect(outbox.installed).toEqual([1]);

        // 2 — The journal and subscription still need the complete older original.
        const [live] = journal.read();
        expect(live).toMatchObject({ sessionId, sessionIndex: 2 });
        const recovered = {
          ...live!,
          sessionId: 'sesn_earlier' as const,
          sessionIndex: 1,
        };
        journal.write(recovered);
        yield* recovery.drain;
        const pending = journal.read();
        expect(pending).toEqual([recovered, live]);
        expect(recovery.prepareSubscriptionCommands()).toEqual([recovered]);
        const earlier = {
          ...allocation,
          sessionId: recovered.sessionId,
          nodeIndex: 3,
          pushIndex: 2,
        };
        const second = {
          ...allocation,
          sessionIndex: 2,
          nodeIndex: 4,
          pushIndex: 3,
        };
        const delivery: IServiceNodeDelivery = {
          _tag: 'Delta',
          generation: 0,
          identity: initial.identity,
          state: initial.state,
          metadata: initial.metadata,
          afterNodeIndex: 2,
          nodeIndex: 4,
          pushIndex: 3,
          outcomeIndex: 0,
          commandCoverage: [earlier, second],
          delta: { upserted: [{ ...first, amount: 3 }], deleted: [] },
        };

        // 3 — Even valid allocations must wait for the resource transaction to commit.
        expect(receiver.view({ ...delivery, afterNodeIndex: 0 })).toBe('gap');
        expect(() =>
          receiver.view({
            ...delivery,
            commandCoverage: [{ ...second, commandName: 'conflict' }],
          }),
        ).toThrow();
        // Node row 2 was installed with only one push. It cannot also carry push 2.
        expect(() =>
          receiver.view({
            ...delivery,
            commandCoverage: [{ ...earlier, nodeIndex: 2 }, second],
          }),
        ).toThrow(
          expect.objectContaining({
            code: 'session-staged-coordinate-conflict',
          }),
        );
        // A final for recovered push 2 would close the first gap after push 1.
        expect(() =>
          receiver.view({
            ...delivery,
            nodeIndex: 6,
            outcomeIndex: 1,
            metadata: {
              ...initial.metadata,
              admittedThroughPushIndex: 2,
              serviceIndex: 2,
              dispositionChainHash: '2'.repeat(64),
            },
            commandCoverage: [
              ...[allocation, earlier].map(entry => ({
                ...entry,
                resolution: {
                  id: `cmd_${entry.pushIndex}` as const,
                  commandName: 'increment',
                  serviceIndex: entry.pushIndex,
                  failure: null,
                },
              })),
              second,
            ],
          }),
        ).toThrow(
          expect.objectContaining({ code: 'session-snapshot-receipt-invalid' }),
        );
        expect(() =>
          receiver.view({
            ...delivery,
            delta: {
              upserted: [{ ...first, modelName: 'missing' }],
              deleted: [],
            },
          }),
        ).toThrow(
          expect.objectContaining({ code: 'node-resource-model-invalid' }),
        );
        expect(readStorage()).toEqual(before);
        expect(journal.read()).toEqual(pending);
        expect(recovery.prepareSubscriptionCommands()).toEqual([recovered]);
        expect(outbox.installed).toEqual([1]);

        // 4 — Only the current Session's allocation releases a local waiter.
        receiver.view(delivery);
        expect(readStorage()).toMatchObject({
          resources: [{ amount: 3 }],
          commands: [
            { nodeIndex: 1, pushIndex: 1 },
            { nodeIndex: 4, pushIndex: 3 },
          ],
        });
        expect(journal.read()).toEqual([]);
        expect(recovery.prepareSubscriptionCommands()).toEqual([
          { ...recovered, nodeId: 'node_replica', nodeIndex: 3, pushIndex: 2 },
        ]);
        expect(outbox.installed).toEqual([1, 2]);
      }),
  );

  it.effect(
    'preserves pending work through same-producer repair and keeps recovery notices nonterminal',
    () =>
      Effect.gen(function* () {
        const replica = yield* openReplica();
        const owned = yield* openReceiver(
          replica,
          () => true,
          () => {},
        );
        yield* Effect.sync(() => owned.receiver.view(initial));
        const staged = owned.lifecycle.runSync(
          stageServiceSessionCommandTx({
            sessionId: 'sesn_replica',
            db: replica.db,
            definition,
            contract: increment,
            payload: {},
            claims,
          }),
        );
        owned.originatingCommands.set(
          sessionSubmissionKey(staged.command),
          'increment',
        );
        const originals = replica.db
          .select()
          .from(replica.dbConfig.schema.commands)
          .all();
        yield* Effect.promise(() =>
          owned.receiver.reset({ preservePending: true }),
        );
        expect(owned.receiver.readSubscriptionRows()).toEqual(originals);
        expect(owned.session.store.getState().initialized).toBeNull();
        yield* Effect.sync(() => owned.receiver.view(initial));
        yield* Effect.sync(() => owned.receiver.attachmentReady());
        expect(
          replica.db.select().from(replica.dbConfig.schema.commands).all(),
        ).toEqual(originals);
        expect(owned.originatingCommands.size).toBe(1);
        expect(owned.reports).toEqual([]);
        owned.receiver.recoveryWarning({
          error: new Error('Unreadable local history'),
        });
        expect(owned.session.store.getState()).toMatchObject({
          status: 'ready',
          failure: { code: 'node-recovery-work-unconfirmed' },
        });
        expect(owned.reports).toMatchObject([{ origin: 'recovery' }]);
        yield* Effect.promise(() =>
          owned.receiver.reset({ preservePending: false }),
        );
        expect(owned.receiver.readSubscriptionRows()).toEqual([]);
        expect(replica.readPending()).toEqual(originals);
      }),
  );

  it.effect(
    'validates admitted identity, commits before own notification and fences a replaced replica',
    () =>
      Effect.gen(function* () {
        const replica = yield* openReplica();
        let active = true;
        const authenticated: Readonly<Record<string, unknown>>[] = [];
        const owned = yield* openReceiver(
          replica,
          () => active,
          admittedClaims => {
            authenticated.push(structuredClone(admittedClaims));
            Object.assign(admittedClaims, { memberId: 'callback-only' });
          },
        );
        const beforeClaims = owned.readStorage();
        const beforeState = owned.readDomainState();
        // Simulate a mistagged RPC delivery before the first installation.
        const { resources, ...header } = initial;
        const mistagged: IServiceNodeDelivery = {
          ...header,
          _tag: 'Delta',
          afterNodeIndex: 0,
          delta: { upserted: resources, deleted: [] },
        };
        Object.assign(mistagged, { _tag: 'Unknown' });
        expect(() => owned.receiver.view(mistagged)).toThrow(
          expect.objectContaining({ code: 'session-node-record-invalid' }),
        );
        const missingCheckpoint = { ...initial };
        Object.assign(missingCheckpoint, {
          metadata: { ...initial.metadata, serviceIndex: undefined },
        });
        expect(() => owned.receiver.view(missingCheckpoint)).toThrow(
          expect.objectContaining({ code: 'session-node-record-invalid' }),
        );
        const mismatch = yield* Effect.try({
          try: () =>
            owned.receiver.view({
              ...initial,
              identity: {
                ...initial.identity,
                claims: { ...claims, authorization: { role: 'writer' } },
              },
            }),
          catch: error => error,
        }).pipe(Effect.exit);
        if (Exit.isSuccess(mismatch)) {
          throw new Error('Expected admitted claim mismatch to refuse');
        }
        expect(Cause.squash(mismatch.cause)).toMatchObject({
          code: 'session-claims-mismatch',
        });
        expect(owned.readStorage()).toEqual(beforeClaims);
        expect(owned.readDomainState()).toEqual(beforeState);
        expect(owned.outbox).toEqual({ installed: [], wake: 0, reset: 0 });
        expect(authenticated).toEqual([]);
        expect(owned.reports).toEqual([]);

        yield* Effect.sync(() => owned.receiver.view(initial));
        expect(owned.session.store.getState()).toMatchObject({
          status: 'ready',
          initialized: { claims, encodedClaims: claims, serviceIndex: 0 },
        });
        expect(authenticated).toEqual([claims]);
        expect(owned.receiver.getEncodedClaims()).toEqual(claims);
        const beforeIdentity = owned.readStorage();
        const identityState = owned.readDomainState();
        const changedIdentity = yield* Effect.try({
          try: () =>
            owned.receiver.view({
              ...initial,
              identity: {
                ...initial.identity,
                definitionHash: 'different-definition',
              },
            }),
          catch: error => error,
        }).pipe(Effect.exit);
        if (Exit.isSuccess(changedIdentity)) {
          throw new Error('Expected bound identity replacement to refuse');
        }
        expect(Cause.squash(changedIdentity.cause)).toMatchObject({
          code: 'session-snapshot-identity-conflict',
        });
        expect(owned.readStorage()).toEqual(beforeIdentity);
        expect(owned.readDomainState()).toEqual(identityState);
        expect(authenticated).toEqual([claims]);

        const staged = yield* stageServiceSessionCommandTx({
          sessionId: 'sesn_replica',
          db: replica.db,
          definition,
          contract: increment,
          payload: {},
          claims,
        });
        owned.originatingCommands.set(
          sessionSubmissionKey(staged.command),
          staged.command.commandName,
        );
        const original = replica.db
          .select()
          .from(replica.dbConfig.schema.commands)
          .get()!;
        const state = initial.state;
        owned.receiver.state({
          ...state,
          blockedWork: true,
          admissionRejection: {
            sessionId: 'sesn_foreign',
            sessionIndex: staged.command.sessionIndex,
            commandName: 'increment',
            failure,
          },
        });
        expect(owned.reports).toEqual([]);
        expect(
          owned.session.store.getState().nodeState?.admissionRejection,
        ).toBeNull();
        const final: Extract<IServiceNodeDelivery, { _tag: 'Snapshot' }> = {
          ...initial,
          metadata: {
            ...initial.metadata,
            serviceIndex: 1,
            dispositionChainHash: '1'.repeat(64),
            admittedThroughPushIndex: 1,
          },
          nodeIndex: 2,
          pushIndex: 1,
          outcomeIndex: 1,
          commandCoverage: [
            {
              sessionId: staged.command.sessionId,
              sessionIndex: staged.command.sessionIndex,
              commandName: 'increment',
              nodeId: 'node_replica',
              nodeIndex: 1,
              pushIndex: 1,
              resolution: {
                id: 'cmd_counter_assigned',
                commandName: 'increment',
                serviceIndex: 1,
                failure,
              },
            },
          ],
        };
        yield* Effect.sync(() => owned.receiver.view(final));
        const settled = replica.db
          .select()
          .from(replica.dbConfig.schema.commands)
          .all();
        expect(settled).toEqual([
          {
            ...original,
            nodeId: 'node_replica',
            nodeIndex: 1,
            pushIndex: 1,
            serviceIndex: 1,
            failure: JSON.stringify(failure),
            inverseOperations: null,
          },
        ]);
        expect(owned.reports).toHaveLength(1);
        expect(owned.reports[0]).toMatchObject({
          origin: 'command',
          error: { code: failure.code },
        });
        expect(owned.committedAtReport).toEqual([
          {
            commands: settled,
            resources: replica.db.select().from(counter.drizzleSchema).all(),
            serviceIndex: 1,
          },
        ]);
        expect(owned.session.store.getState()).toMatchObject({
          status: 'ready',
          initialized: { serviceIndex: 1 },
        });
        expect(owned.originatingCommands.size).toBe(0);
        yield* Effect.sync(() => owned.receiver.view(final));
        expect(owned.reports).toHaveLength(1);
        expect(owned.originatingCommands.size).toBe(0);
        expect(owned.reports).toHaveLength(1);
        const pending = yield* stageServiceSessionCommandTx({
          sessionId: 'sesn_replica',
          db: replica.db,
          definition,
          contract: increment,
          payload: {},
          claims,
        });
        owned.originatingCommands.set(
          sessionSubmissionKey(pending.command),
          pending.command.commandName,
        );

        active = false;
        yield* Effect.promise(() => owned.lifecycle.dispose());
        const replacement = yield* openReceiver(
          replica,
          () => true,
          () => {},
        );
        yield* Effect.sync(() => replacement.receiver.view(final));
        const replacementStorage = replacement.readStorage();
        const replacementState = replacement.readDomainState();
        const oldOutbox = { ...owned.outbox };
        const oldMap = [...owned.originatingCommands];
        yield* Effect.sync(() =>
          owned.receiver.view({
            ...final,
            metadata: {
              ...final.metadata,
              serviceIndex: 2,
              dispositionChainHash: '2'.repeat(64),
            },
            nodeIndex: 3,
            resources: [{ ...first, amount: 999 }],
          }),
        );
        owned.receiver.state({
          ...state,
          authentication: 'signed-out',
          blockedWork: true,
        });
        yield* Effect.promise(() => owned.receiver.reset());
        yield* Effect.sync(() => owned.receiver.attachmentReady());
        expect(replacement.readStorage()).toEqual(replacementStorage);
        expect(replacement.readDomainState()).toEqual(replacementState);
        expect(owned.outbox).toEqual(oldOutbox);
        expect([...owned.originatingCommands]).toEqual(oldMap);
        expect(owned.reports).toHaveLength(1);
        expect(replacement.reports).toEqual([]);
      }),
  );

  it.effect(
    'stops installation when the admitted-claims callback retires the lifetime',
    () =>
      Effect.gen(function* () {
        const replica = yield* openReplica();
        let active = true;
        const observed: Readonly<Record<string, unknown>>[] = [];
        const owned = yield* openReceiver(
          replica,
          () => active,
          admittedClaims => {
            observed.push(structuredClone(admittedClaims));
            active = false;
          },
        );
        const before = owned.readStorage();
        const state = owned.readDomainState();
        yield* Effect.sync(() => owned.receiver.view(initial));
        expect(observed).toEqual([claims]);
        expect(owned.readStorage()).toEqual(before);
        expect(owned.readDomainState()).toEqual(state);
        expect(owned.outbox).toEqual({ installed: [], wake: 0, reset: 0 });
        expect(owned.reports).toEqual([]);
      }),
  );
});
