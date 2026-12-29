import { describe, expect, it } from '@effect/vitest';
import { makeSessionLifecycle } from '@zerospin/browser/makeSessionLifecycle';
import { makeOutboxSubscriber } from '@zerospin/browser/outbox/makeOutboxSubscriber';
import { makeServiceReplicaReceiver } from '@zerospin/browser/sessionReplica/makeServiceReplicaReceiver';
import { makeStagedCommandJournal } from '@zerospin/browser/stagedCommandJournal/makeStagedCommandJournal';
import {
  recoverStagedCommands,
  type IStagedCommandRecovery,
} from '@zerospin/browser/stagedCommandJournal/recoverStagedCommands';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import type { IServiceNodeDelivery } from '@zerospin/core/Node/types';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { ServiceNodeCommandSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import { makeServiceSession } from '@zerospin/core/serviceSession/make/makeServiceSession';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLockKey } from '@zerospin/core/serviceSession/make/makeServiceSessionLockKey';
import { makeServiceSessionSpec } from '@zerospin/core/serviceSession/make/makeServiceSessionSpec';
import { serviceSessionRepoTables } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { stageServiceSessionCommandTx } from '@zerospin/core/serviceSession/stageServiceSessionCommandTx';
import { recognizeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { stubLocalStorage } from './localStorage.ts';
import {
  allocation,
  baseline,
  changedBinding,
  memberClaims as claims,
  failure,
  incrementContract,
  invalidSnapshots,
  member,
  models,
  observeReplica,
  openReplicaDb,
  resolution,
  sessionId,
  snapshot,
} from './replicaFixture.ts';

const increment = makeContract({
  definition: defineServiceContract('increment'),
  ...incrementContract,
});
const release = makeService({
  definition: defineService({ name: 'replica' }),
  version: 1,
  models,
  actors: {
    system: makeActor({
      definition: defineServiceActor({ name: 'system' }),
      version: 1,
      db: makeQueryDbVersion({ models }),
      selections: {},
      contracts: { increment },
    }),
  },
});
const definition = makeServiceSessionDefinition({
  identity: makeIdentity({ userId: primitives.text() }),
  ...member,
  serviceName: release.name,
  serviceVersion: release.version,
  models,
  contracts: release.contracts,
});
const initial: Extract<IServiceNodeDelivery, { _tag: 'Snapshot' }> = {
  ...snapshot,
  identity: {
    ...snapshot.identity,
    serviceName: release.name,
    serviceVersion: release.version,
    claims: structuredClone(claims),
  },
  metadata: { ...snapshot.metadata, serviceIndex: 0 },
};
const { identity, metadata, state } = initial;
const command = {
  sessionId,
  definition,
  contract: increment,
  payload: {},
  claims,
};
const final = {
  ...initial,
  nodeIndex: 2,
  pushIndex: 1,
  outcomeIndex: 1,
  metadata: {
    ...metadata,
    serviceIndex: 1,
    dispositionChainHash: '1'.repeat(64),
    admittedThroughPushIndex: 1,
  },
  commandCoverage: [
    { ...allocation, resolution: { ...resolution, serviceIndex: 1 } },
  ],
};
type IResolution = NonNullable<
  IServiceNodeDelivery['commandCoverage'][number]['resolution']
>;

function openFixture(
  recovery?: IStagedCommandRecovery<
    typeof ServiceNodeCommandSchema.Type,
    IResolution
  >,
) {
  return Effect.gen(function* () {
    const { dbConfig, db } = yield* openReplicaDb(serviceSessionRepoTables);
    const lock = makeServiceSessionSpec(definition).serviceSessionLock;
    const readPending = () => db.select().from(dbConfig.schema.commands).all();
    const replica = {
      definition,
      models,
      lock,
      dbConfig,
      db,
      readPending,
      serviceSessionLockKey: yield* makeServiceSessionLockKey(lock),
    };
    const readStorage = () => ({
      commands: readPending(),
      metadata: db.select().from(dbConfig.schema.serviceSessionMetadata).all(),
      resources: db.select().from(models.counter.drizzleSchema).all(),
    });
    const attach = Effect.gen(function* () {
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
      const { store, reportFailure } = session;
      lifecycle = makeSessionLifecycle<unknown, never>({
        layer: undefined,
        infrastructure: Layer.empty,
        store,
        reportFailure,
        telemetryCollector: store.getState().telemetryCollector,
        onDispose: () => session.release(),
      });
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => lifecycle.dispose()),
      );
      const observed = observeReplica({
        pendingCount: () => 0,
        reportFailure,
        recognizeFailure: (_, failure) =>
          recognizeZerospinError(Schema.Never, failure),
      });
      const receiver = yield* makeServiceReplicaReceiver<typeof definition>({
        session,
        replica,
        execution: lifecycle,
        recovery,
        boundClaims: claims,
        ...observed.bindings,
      });
      const readState = () => {
        const { status, initialized, nodeState, failure } = store.getState();
        return { status, initialized, nodeState, failure };
      };
      return { ...observed, receiver, lifecycle, readState, session };
    });
    return { ...(yield* attach), attach, db, readStorage };
  });
}

describe('Service browser replica', () => {
  const conflict = 'session-snapshot-identity-conflict';
  for (const [field, changed, code] of [
    ...invalidSnapshots(initial),
    [
      'serviceName',
      { identity: { ...identity, serviceName: 'other' } },
      conflict,
    ],
    [
      'serviceVersion',
      { identity: { ...identity, serviceVersion: 2 } },
      conflict,
    ],
    [
      'missing serviceIndex',
      { metadata: { ...metadata, serviceIndex: undefined } },
      'session-node-record-invalid',
    ],
    [
      'null serviceIndex',
      { metadata: { ...metadata, serviceIndex: null } },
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
            readState,
            authenticated,
            reports,
            outbox,
          } = yield* openFixture();
          const before = readStorage();
          const store = readState();
          const input = Object.assign(structuredClone(initial), changed);
          expect(() => receiver.view(input)).toThrow(
            expect.objectContaining({ code }),
          );
          expect(readStorage()).toEqual(before);
          expect(readState()).toEqual(store);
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
          readState,
          authenticated,
          hooks,
          reports,
          outbox,
        } = yield* openFixture();
        hooks.claims = admitted =>
          Object.assign(admitted, { identity: { userId: 'callback-only' } });
        receiver.view(initial);
        expect(readState()).toMatchObject({
          status: 'ready',
          initialized: { claims, encodedClaims: claims, serviceIndex: 0 },
        });
        expect(receiver.getEncodedClaims()).toEqual(claims);
        const before = readStorage();
        const store = readState();
        expect(() =>
          receiver.view({ ...initial, identity: { ...identity, ...changed } }),
        ).toThrow(expect.objectContaining({ code: conflict }));
        expect(readStorage()).toEqual(before);
        expect(readState()).toEqual(store);
        expect(authenticated).toEqual([claims]);
        expect(outbox).toEqual(['wake']);
        expect(reports).toEqual([]);
      }),
  );

  it.effect(
    'stops installation when the claims callback retires the lifetime',
    () =>
      Effect.gen(function* () {
        const {
          receiver,
          readStorage,
          readState,
          authenticated,
          hooks,
          controller,
          outbox,
          reports,
        } = yield* openFixture();
        hooks.claims = () => controller.abort();
        const before = readStorage();
        const store = readState();
        receiver.view(initial);
        expect(authenticated).toEqual([claims]);
        expect(readStorage()).toEqual(before);
        expect(readState()).toEqual(store);
        expect(outbox).toEqual([]);
        expect(reports).toEqual([]);
      }),
  );

  // 1. Repair the producer. 2. Withdraw ownership before installing a replacement.
  it.effect(
    'preserves pending work on repair and keeps recovery notices nonterminal',
    () =>
      Effect.gen(function* () {
        const {
          session,
          receiver,
          db,
          lifecycle,
          readState,
          readStorage,
          originatingCommands,
          reports,
        } = yield* openFixture();
        receiver.view(initial);
        const staged = lifecycle.runSync(
          stageServiceSessionCommandTx({ ...command, db }),
        );
        const key = sessionSubmissionKey(staged.command);
        originatingCommands.set(key, 'increment');
        // 1 — A warning must leave the recovered Session usable.
        const originals = readStorage().commands;
        yield* Effect.promise(() => receiver.reset({ preservePending: true }));
        expect(receiver.readSubscriptionRows()).toEqual(originals);
        expect(readState().initialized).toBeNull();
        const unavailable = expect.objectContaining({
          code: 'session-not-initialized',
        });
        expect(() => session.identity).toThrow(unavailable);
        receiver.view(initial);
        receiver.attachmentReady();
        expect(session.identity).toEqual(claims.identity);
        expect(readStorage().commands).toEqual(originals);
        expect(originatingCommands.get(key)).toBe('increment');
        expect(reports).toEqual([]);
        receiver.recoveryWarning({
          error: new Error('Unreadable local history'),
        });
        expect(readState()).toMatchObject({
          status: 'ready',
          failure: { code: 'node-recovery-work-unconfirmed' },
        });
        expect(reports).toMatchObject([{ origin: 'recovery' }]);
        // 2 — Subscription interests disappear before storage changes.
        yield* Effect.promise(() => receiver.reset({ preservePending: false }));
        expect(receiver.readSubscriptionRows()).toEqual([]);
        expect(readStorage().commands).toEqual(originals);
        expect(originatingCommands.size).toBe(0);
      }),
  );

  // 1. Reject a peer command. 2. Settle our own command at the same index.
  it.effect(
    'hides a foreign admission rejection and reports its own failure once after commit',
    () =>
      Effect.gen(function* () {
        const {
          receiver,
          db,
          readState,
          readStorage,
          originatingCommands,
          reports,
          hooks,
        } = yield* openFixture();
        receiver.view(initial);
        const staged = yield* stageServiceSessionCommandTx({ ...command, db });
        const key = sessionSubmissionKey(staged.command);
        originatingCommands.set(key, 'increment');
        const [original] = readStorage().commands;
        // 1 — The foreign failure must leave our interest intact.
        receiver.state({
          ...state,
          blockedWork: true,
          admissionRejection: {
            sessionId: 'sesn_foreign',
            sessionIndex: staged.command.sessionIndex,
            commandName: 'increment',
            failure,
          },
        });
        expect(reports).toEqual([]);
        expect(readState().nodeState?.admissionRejection).toBeNull();
        expect(originatingCommands.get(key)).toBe('increment');

        // 2 — A new transaction can start only after the failed edit commits.
        hooks.report = () => {
          db.run(sql`BEGIN IMMEDIATE`);
          db.run(sql`ROLLBACK`);
          const committed = readStorage();
          expect(committed.commands).toEqual([
            {
              ...original,
              nodeId: 'node_replica',
              nodeIndex: 1,
              pushIndex: 1,
              serviceIndex: 1,
              inverseOperations: null,
              failure: JSON.stringify(failure),
            },
          ]);
          expect(committed.resources).toMatchObject([{ amount: 0 }]);
          expect(readState()).toMatchObject({
            status: 'ready',
            initialized: { serviceIndex: 1 },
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
        expect(originatingCommands.size).toBe(0);
      }),
  );

  // 1. Settle one edit and leave another pending. 2. Reattach and invoke retired handlers.
  it.effect(
    'fences stale handlers after a replacement replays a pending edit',
    () =>
      Effect.gen(function* () {
        const {
          receiver,
          db,
          readStorage,
          originatingCommands,
          reports,
          outbox,
          controller,
          lifecycle,
          attach,
        } = yield* openFixture();
        receiver.view(initial);
        // 1 — Only the original lifetime may report this failure.
        const first = yield* stageServiceSessionCommandTx({ ...command, db });
        originatingCommands.set(
          sessionSubmissionKey(first.command),
          'increment',
        );
        receiver.view(final);
        expect(reports).toMatchObject([
          { origin: 'command', error: { code: failure.code } },
        ]);
        const pending = yield* stageServiceSessionCommandTx({ ...command, db });
        const key = sessionSubmissionKey(pending.command);
        originatingCommands.set(key, 'increment');
        // 2 — Reuse the settled snapshot under a new receiver.
        controller.abort();
        yield* Effect.promise(() => lifecycle.dispose());
        const replacement = yield* attach;
        replacement.receiver.view(final);
        const replaced = readStorage();
        const store = replacement.readState();
        expect(replaced.commands).toMatchObject([
          {
            sessionIndex: 1,
            serviceIndex: 1,
            failure: JSON.stringify(failure),
          },
          { sessionIndex: 2, serviceIndex: null, nodeId: null },
        ]);
        expect(replaced.resources).toMatchObject([{ amount: 1 }]);
        expect(store.initialized?.serviceIndex).toBe(1);
        expect(replacement.reports).toEqual([]);
        receiver.view({
          ...final,
          nodeIndex: 3,
          metadata: {
            ...final.metadata,
            serviceIndex: 2,
            dispositionChainHash: '2'.repeat(64),
          },
          resources: [{ ...baseline, amount: 999 }],
        });
        receiver.state({
          ...state,
          authentication: 'signed-out',
          blockedWork: true,
        });
        yield* Effect.promise(() => receiver.reset());
        receiver.attachmentReady();
        expect(readStorage()).toEqual(replaced);
        expect(replacement.readState()).toEqual(store);
        expect(outbox).toEqual(['wake', 1, 'wake']);
        expect(originatingCommands.get(key)).toBe('increment');
        expect(reports).toHaveLength(1);
        expect(replacement.reports).toEqual([]);
      }),
  );
});

describe('Service journal installation', () => {
  const earlier = {
    ...allocation,
    sessionId: 'sesn_earlier',
    nodeIndex: 3,
    pushIndex: 2,
  } as const;
  const second = { ...allocation, sessionIndex: 2, nodeIndex: 4, pushIndex: 3 };
  const delivery: IServiceNodeDelivery = {
    _tag: 'Delta',
    generation: 0,
    identity,
    state,
    metadata,
    afterNodeIndex: 2,
    nodeIndex: 4,
    pushIndex: 3,
    outcomeIndex: 0,
    commandCoverage: [earlier, second],
    delta: { upserted: [{ ...baseline, amount: 3 }], deleted: [] },
  };
  const invalidPartition = 'session-snapshot-pending-partition-invalid';
  const conflict = 'session-staged-coordinate-conflict';
  const earlierFinal = {
    ...earlier,
    resolution: { ...resolution, serviceIndex: 2 },
  };
  const finals = {
    nodeIndex: 6,
    outcomeIndex: 2,
    metadata: {
      ...metadata,
      admittedThroughPushIndex: 2,
      serviceIndex: 2,
      dispositionChainHash: '2'.repeat(64),
    },
    commandCoverage: [
      {
        ...allocation,
        resolution: {
          ...resolution,
          id: 'cmd_first' as const,
          serviceIndex: 1,
          failure: null,
        },
      },
      earlierFinal,
      second,
    ],
  };

  /*
   * 1. Stage two edits and install only the first allocation.
   * 2. Recover an earlier Session's original alongside the pending edit.
   * 3. Refuse a broken delivery without retiring either original, then retry.
   */
  for (const [problem, changed, code] of [
    [
      'wrong live command',
      { commandCoverage: [{ ...second, commandName: 'other' }] },
      invalidPartition,
    ],
    [
      'wrong recovered command',
      { commandCoverage: [{ ...earlier, commandName: 'other' }] },
      invalidPartition,
    ],
    [
      'foreign Session',
      { commandCoverage: [{ ...earlier, sessionId: 'sesn_other' }] },
      invalidPartition,
    ],
    [
      'duplicate interest',
      { commandCoverage: [earlier, earlier] },
      invalidPartition,
    ],
    [
      'push ahead of installed prefix',
      { commandCoverage: [{ ...earlier, nodeIndex: 2 }, second] },
      conflict,
    ],
    [
      'overlapping pushes',
      { commandCoverage: [earlier, { ...second, pushIndex: 2 }] },
      conflict,
    ],
    [
      'final closing first outcome gap',
      { ...finals, outcomeIndex: 1 },
      'session-snapshot-receipt-invalid',
    ],
    [
      'resolution ahead of checkpoint',
      { ...finals, metadata: { ...finals.metadata, serviceIndex: 1 } },
      'session-snapshot-receipt-invalid',
    ],
    [
      'missing model',
      {
        delta: {
          upserted: [{ ...baseline, modelName: 'missing' }],
          deleted: [],
        },
      },
      'node-resource-model-invalid',
    ],
  ] as const) {
    it.effect(
      `preserves live and recovered originals through a gap and ${problem}`,
      () =>
        Effect.gen(function* () {
          stubLocalStorage();
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              vi.unstubAllGlobals();
            }),
          );
          const decode = Schema.decodeUnknownSync(ServiceNodeCommandSchema);
          const journal = makeStagedCommandJournal({
            prefix: 'service',
            identityKey: metadata.sessionKey,
            nodeId: metadata.nodeId,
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
            identityKey: () => metadata.sessionKey,
            decode,
            resolutionIndex: (resolution: IResolution) =>
              resolution.serviceIndex,
            attachment: () => ({
              subscriber: async () => subscriber,
              isCurrent: () => true,
            }),
            isActive: () => true,
          });
          const { receiver, lifecycle, db, readStorage, outbox } =
            yield* openFixture(recovery);

          // 1 — Only the second increment needs optimistic replay.
          receiver.view(initial);
          for (let index = 1; index <= 2; index++) {
            lifecycle.runSync(
              stageServiceSessionCommandTx({
                ...command,
                db,
                onCommandStaged: receiver.getOnCommandStaged(),
              }),
            );
          }
          receiver.view({
            ...initial,
            nodeIndex: 2,
            pushIndex: 1,
            resources: [{ ...baseline, amount: 1 }],
            commandCoverage: [
              allocation,
              { ...second, nodeId: null, nodeIndex: null, pushIndex: null },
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
          expect(outbox).toEqual(['wake', 1, 'wake']);

          // 2 — The earlier original shares its Session index with the installed command.
          const [live] = journal.read();
          expect(live).toMatchObject({ sessionId, sessionIndex: 2 });
          const recovered = {
            ...live!,
            sessionId: earlier.sessionId,
            sessionIndex: 1,
          };
          journal.write(recovered);
          yield* recovery.drain;
          const pending = [recovered, live];
          expect(journal.read()).toEqual(pending);
          expect(recovery.prepareSubscriptionCommands()).toEqual([recovered]);

          // 3 — Only installed evidence releases a waiter, and only for this Session.
          expect(receiver.view({ ...delivery, afterNodeIndex: 0 })).toBe('gap');
          expect(readStorage()).toEqual(before);
          expect(journal.read()).toEqual(pending);
          expect(() => receiver.view({ ...delivery, ...changed })).toThrow(
            expect.objectContaining({ code }),
          );
          expect(readStorage()).toEqual(before);
          expect(journal.read()).toEqual(pending);
          expect(recovery.prepareSubscriptionCommands()).toEqual([recovered]);
          expect(outbox).toEqual(['wake', 1, 'wake']);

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
            {
              ...recovered,
              nodeId: 'node_replica',
              nodeIndex: 3,
              pushIndex: 2,
            },
          ]);
          expect(outbox).toEqual(['wake', 1, 'wake', 2, 'wake']);
        }),
    );
  }
});
