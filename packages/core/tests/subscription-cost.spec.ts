import { describe, expect, it } from '@effect/vitest';
import { SQLITE_DONE, SQLITE_ROW } from '@livestore/wa-sqlite';
import { makeStandaloneWorkerRuntime } from '@zerospin/browser/StandaloneNode/makeStandaloneWorkerRuntime';
import { standaloneStorageKey } from '@zerospin/browser/StandaloneNode/standaloneIdentity';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import { stageAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import type {
  ISqliteClient,
  ISqliteDrizzleDb,
} from '@zerospin/core/drizzle/types';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { modelRef } from '@zerospin/core/models/modelRef';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';
import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { serviceCheckpointView } from '@zerospin/core/serviceSession/serviceCheckpointView';
import type { IServicePushResolution } from '@zerospin/core/serviceSession/ServicePushResolutionSchema';
import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { stageServiceSessionCommandTx } from '@zerospin/core/serviceSession/stageServiceSessionCommandTx';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { makeLiveQuery } from '@zerospin/live-query/makeLiveQuery';
import { CuidFactory, primitives, type IAnyTables } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { openMemory, openTestDb } from '../../../tests/support/openTestDb.ts';

import { observeInstallation } from './fixtures/recovery/installation.ts';
import {
  fixtureView,
  seedPagedAggregateNode,
} from './fixtures/recovery/seedPagedAggregateNode.ts';
import { nodeDb, openReplica } from './nodeDb.ts';

const draft = defineModel({ name: 'draft', abbreviation: 'dft' });
const models = {
  draft: makeModel({
    definition: draft,
    version: 1,
    attributes: { subject: primitives.text() },
    indexes: [],
  }),
  attachment: makeModel({
    definition: defineModel({ name: 'attachment', abbreviation: 'att' }),
    version: 1,
    attributes: {
      draftId: modelRef({
        model: draft,
        nullable: false,
        relation: 'draft',
        inverse: 'attachments',
      }),
    },
    indexes: [],
  }),
};
const dates = { version: 1, createdAt: new Date(0), updatedAt: new Date(0) };
const edited = {
  ...dates,
  modelName: 'draft',
  id: 'dft_first' as const,
  subject: '',
};
const baseline = (count: number) => ({
  dispositionChainHash: '0'.repeat(64),
  resolvedThrough: 0,
  resources: [
    ...Array.from({ length: count }, (_, i) => ({
      ...edited,
      id: 'dft_other' + i,
    })),
    ...Array.from({ length: count }, (_, i) => ({
      ...dates,
      modelName: 'attachment',
      id: 'att_' + i,
      draftId: 'dft_other' + i,
    })),
  ],
});
const sessionId = 'sesn_editor' as const;
const actor = {
  actorName: 'editor',
  actorVersion: 1,
  sessionName: 'compose',
} as const;
const binding = { ...actor, systemName: 'mail' };
const aggregate = { aggregateName: 'mailbox', aggregateVersion: 1 } as const;
const service = { serviceName: 'mailbox', serviceVersion: 1 } as const;
const claims = {
  aggregateId: 'one',
  identity: { userId: 'member' },
  projection: {},
  identityBindings: {},
};
const identity = {
  ...binding,
  apiUrl: 'https://mail.example',
  publishableKey: 'pub_test',
  definitionHash: 'mail',
};
const operations = {
  create: models.draft.operations.create,
  update: models.draft.operations.update,
};
function writeSubject(evaluations: string[], action: 'create' | 'update') {
  return {
    version: 1,
    payload: { subject: primitives.text() },
    operations,
    program: Effect.fn('writeSubject')(function* (
      props: IContractProgramInput<
        { payload: { subject: string } },
        typeof operations
      >,
    ) {
      const { operations, payload } = props;
      evaluations.push(payload.subject);
      yield* operations[action]({ resourceId: edited.id, attributes: payload });
    }),
  } as const;
}
const peerFinal = {
  id: 'cmd_peer',
  commandName: 'create',
  failure: null,
  dispositionChainHash: 'e'.repeat(64),
  delta: {
    upserted: [{ ...edited, id: 'dft_peer', subject: 'Peer' }],
    deleted: [],
  },
} as const;
const firstFinal = {
  pushIndex: 1,
  id: 'cmd_first',
  commandName: 'create',
  failure: null,
  dispositionChainHash: '1'.repeat(64),
} as const;
const secondFinal = {
  pushIndex: 2,
  id: 'cmd_second',
  commandName: 'edit',
  failure: null,
  dispositionChainHash: '2'.repeat(64),
} as const;

function draftDelta(createdAt: Date, updatedAt: Date, subject: string) {
  return {
    upserted: [{ ...edited, createdAt, updatedAt, subject }],
    deleted: [],
  };
}

function openProjection<TABLES extends IAnyTables>(tables: TABLES) {
  return Effect.gen(function* () {
    const db = yield* openReplica(models, tables);
    const storage = yield* openTestDb({});
    const durable = storage.db.$client;
    const optimistic = yield* Effect.promise(openMemory);
    const context = yield* Effect.context<never>();
    const projection = {
      openMemory: async () => optimistic,
      runSync: Effect.runSyncWith(context),
    };
    return { db, durable, optimistic, projection };
  });
}

// Count SQLite work inside statements too. A keyed update can still scan a referencing table.
function observeSql(client: ISqliteClient) {
  const { sqlite3, db } = client;
  if (
    !('progress_handler' in sqlite3) ||
    typeof sqlite3.progress_handler !== 'function' ||
    !('sql' in sqlite3) ||
    typeof sqlite3.sql !== 'function'
  ) {
    throw new Error('SQLite VM counters unavailable');
  }
  let steps = 0,
    reads = 0,
    writes = 0;
  sqlite3.progress_handler(
    db,
    1,
    () => {
      steps++;
      return 0;
    },
    null,
  );
  const { sql: statementSql, step } = sqlite3;
  sqlite3.step = statement => {
    const result = step(statement);
    const mutation = /^\s*(?:insert|update|delete)/i.test(
      statementSql(statement),
    );
    if (result === SQLITE_ROW && !mutation) reads++;
    if (result === SQLITE_DONE && mutation) writes += sqlite3.changes(db);
    return result;
  };
  return () => {
    const counts = { steps, reads, writes };
    steps = reads = writes = 0;
    return counts;
  };
}

function observeWork(
  durable: ISqliteClient,
  optimistic: ISqliteClient,
  db: ISqliteDrizzleDb,
  evaluations: string[],
) {
  return Effect.gen(function* () {
    durable.sqlite3.exec(
      durable.db,
      `
      CREATE TEMP TRIGGER preserve_key BEFORE UPDATE OF id ON draft
      BEGIN SELECT RAISE(ABORT, 'Unnecessary draft key rewrite'); END;
    `,
    );
    const notifications: string[] = [];
    for (const id of [edited.id, 'dft_other0'] as const) {
      const query = makeLiveQuery({
        client: db.$client,
        read: dependencies =>
          Effect.runSync(
            makeContractReadDb({ db, models, dependencies }).findFirst(
              models.draft,
              { where: { id: { eq: id } } },
            ),
          ),
      });
      const stop = query.subscribe();
      const unsubscribe = query.store.subscribe(({ data }) =>
        notifications.push(id + '=' + data?.subject),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribe();
          stop();
        }),
      );
    }
    const storage = observeSql(durable);
    const prediction = observeSql(optimistic);
    const replica = observeSql(db.$client);
    return (delivery?: IAggregateNodeDelivery | IServiceNodeDelivery) => ({
      durable: storage(),
      optimistic: prediction(),
      session: replica(),
      rows:
        delivery?._tag === 'Snapshot'
          ? 'snapshot'
          : delivery
            ? delivery.delta.upserted.length + delivery.delta.deleted.length
            : 0,
      evaluations: evaluations.splice(0),
      notifications: notifications.splice(0),
    });
  });
}

describe('Subscription cost', () => {
  /*
   * 1. Subscribe to a Standalone producer with no pending work.
   * 2. Measure one automatic execution and the empty lookup as history grows.
   */
  it.effect('Standalone drain skips the completed push prefix', () =>
    Effect.gen(function* () {
      // 1 — Each original creates one draft and retains one final outcome.
      const record = makeContract({
        definition: defineAggregateContract('record'),
        version: 1,
        payload: { id: primitives.id({ abbreviation: 'dft' }) },
        operations: { create: models.draft.operations.create },
        program: ({ payload, operations }) =>
          operations.create({
            resourceId: payload.id,
            attributes: { subject: 'Draft' },
          }),
      });
      const definition = makeAggregateSessionDefinition<ISystem>()({
        identity: makeIdentity({ userId: primitives.text() }),
        systemName: 'standalone',
        ...aggregate,
        ...actor,
        models: { draft: models.draft },
        contracts: { record },
      });
      const {
        db: { $client: durable },
      } = yield* openTestDb({});
      const path = '/one';
      const runtime = makeStandaloneWorkerRuntime({
        sessionKey: yield* Effect.promise(() =>
          standaloneStorageKey(definition, path),
        ),
        execution: { sessionDefinition: definition },
        ownership: Promise.resolve(),
        openMemory,
        openStorage: async () => ({
          db: nodeDb(durable),
          close: async () => {},
        }),
      });
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await runtime.stop();
          await runtime.closeStorage();
        }),
      );
      const { node } = yield* Effect.promise(() =>
        runtime.attach({
          sessionName: definition.sessionName,
          pattern: path,
          path,
          claims,
        }),
      );
      const lastPushIndex = 33;
      const completed = Promise.withResolvers<void>();
      yield* Effect.promise(() =>
        node.subscribe({
          sessionId,
          requests: () => [],
          view: async delivery => {
            if (delivery.outcomeIndex === lastPushIndex) completed.resolve();
          },
        }),
      );
      yield* runtime.drainProgram();

      // 2 — Compare a single outstanding original after one and 32 completed pushes.
      const measure = observeSql(durable);
      const costs = [];
      for (
        let sessionIndex = 1;
        sessionIndex <= lastPushIndex;
        sessionIndex++
      ) {
        yield* Effect.promise(() =>
          node.accept({
            ...aggregate,
            ...actor,
            aggregateId: claims.aggregateId,
            id: null,
            nodeId: null,
            nodeIndex: null,
            pushIndex: null,
            sessionId,
            sessionIndex,
            commandName: 'record',
            contractVersion: 1,
            claims,
            payload: JSON.stringify({ id: `dft_${sessionIndex}` }),
            stagingOutcome: {
              result: null,
              completedAt: new Date(0).toISOString(),
            },
          }),
        );
        measure();
        yield* runtime.drainProgram();
        if (sessionIndex === 2 || sessionIndex === lastPushIndex) {
          const drain = measure();
          yield* runtime.drainProgram();
          costs.push({ drain, empty: measure() });
        }
      }
      yield* Effect.promise(() => completed.promise);
      expect(costs[1]).toEqual(costs[0]);
    }),
  );

  const admission = {
    pushIndex: 1,
    admission: { _tag: 'Admitted', id: firstFinal.id },
  } as const;
  const firstPush = {
    pushIndex: 1,
    sessionId,
    sessionIndex: 1,
    commandName: 'create',
  };
  const admittedProgress = {
    metadata: { admittedThroughPushIndex: 1 },
    outcomeIndex: 0,
  };
  // Peer change, A's allocation and A's final replay B without changing its subject.
  // Only B's changed final should refresh the matching live query.
  const expectedWork = [
    { rows: 0, evaluations: ['A'], notifications: ['dft_first=A'] },
    { rows: 0, evaluations: ['B'], notifications: ['dft_first=B'] },
    { rows: 1, evaluations: ['A', 'B'], notifications: [] },
    { rows: 1, evaluations: ['A', 'B'], notifications: [] },
    { rows: 1, evaluations: ['B'], notifications: [] },
    { rows: 0, evaluations: [], notifications: [] },
    { rows: 0, evaluations: ['B'], notifications: [] },
    { rows: 1, evaluations: [], notifications: ['dft_first=B!'] },
  ];

  // 1. Stage two edits. 2. Install peer work and allocations. 3. Resolve both edits.
  it.effect(
    'Aggregate edits cost the same with unrelated drafts and attachments',
    () =>
      Effect.gen(function* () {
        const costs = [];
        for (const count of [1, 512]) {
          const evaluations: string[] = [];
          const create = makeContract({
            definition: defineAggregateContract('create'),
            ...writeSubject(evaluations, 'create'),
          });
          const edit = makeContract({
            definition: defineAggregateContract('edit'),
            ...writeSubject(evaluations, 'update'),
          });
          const definition = makeAggregateSessionDefinition<ISystem>()({
            identity: makeIdentity({ userId: primitives.text() }),
            ...binding,
            ...aggregate,
            models,
            contracts: { create, edit },
          });
          const { durable, optimistic, projection, db } = yield* openProjection(
            aggregateSessionRepoDbConfig.tables,
          );
          const bound = {
            ...identity,
            ...aggregate,
            aggregateId: claims.aggregateId,
            claims,
          };
          const node = new AggregateNode(
            nodeDb(durable),
            { identity: bound, lock: makeAggregateSessionLock(definition) },
            yield* Effect.promise(() =>
              makeAggregateNodeOptimisticView({
                sessionDefinition: definition,
                ...projection,
              }),
            ),
            definition,
          );
          yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
          const stream = observeInstallation<IAggregateNodeDelivery>(input =>
            Effect.runSync(
              installAggregateNodeView({ db, definition, sessionId, ...input }),
            ),
          );
          const attachment = yield* Effect.promise(async () => {
            const attachment = await seedPagedAggregateNode(
              node,
              baseline(count).resources,
            );
            const { view } = stream;
            await node.subscribe({ sessionId, requests: () => [], view });
            return attachment;
          });
          const initialized = yield* makeInitializedAggregateSession({
            sessionDefinition: definition,
            db,
            admitted: { ...bound, sessionId },
          });

          // 1 — Start counting after snapshot installation.
          expect(db.values(sql`PRAGMA foreign_key_list(attachment)`)).toEqual(
            [],
          );
          const record = yield* observeWork(
            durable,
            optimistic,
            db,
            evaluations,
          );
          const commands: IAggregateNodeCommand[] = [];
          const phases = [];
          for (const [contractName, contract, subject] of [
            ['create', create, 'A'],
            ['edit', edit, 'B'],
          ] as const) {
            yield* stageAggregateSessionCommandTx(db, {
              initialized,
              contractName,
              contract,
              payload: { subject },
              onCommandStaged: command => commands.push(command),
            });
            phases.push(record());
          }
          yield* Effect.promise(async () => {
            // 2 — A peer changes another draft before either allocation.
            const peer = {
              aggregateIndex: 1,
              dispositionChainHash: peerFinal.dispositionChainHash,
            };
            await node.receiveRange(attachment, {
              range: {
                from: {
                  aggregateIndex: 0,
                  dispositionChainHash: '0'.repeat(64),
                },
                through: peer,
                delta: peerFinal.delta,
              },
              view: aggregateCheckpointView(fixtureView, peer),
              resolutions: [],
            });
            phases.push(record(await stream.next()));
            for (const command of commands) {
              await node.accept(command);
              phases.push(record(await stream.next()));
            }

            // 3 — A resolves under B. Only the final for B changes the visible subject.
            expect(await node.nextPush()).toMatchObject(firstPush);
            await node.admitted(admission);
            expect(await node.synchronizationProgress()).toMatchObject(
              admittedProgress,
            );
            phases.push(record(await stream.next()));
            const createdAt = new Date(commands[0]!.stagingOutcome.completedAt);
            const updatedAt = new Date(commands[1]!.stagingOutcome.completedAt);
            let previous = peer;
            for (const [offset, final, resourceUpdatedAt, subject] of [
              [0, firstFinal, createdAt, 'A'],
              [1, secondFinal, updatedAt, 'B!'],
            ] as const) {
              const {
                claims,
                nodeIndex: _nodeIndex,
                stagingOutcome: _staging,
                ...original
              } = commands[offset]!;
              const through = {
                aggregateIndex: offset + 2,
                dispositionChainHash: final.dispositionChainHash,
              };
              await node.receiveRange(attachment, {
                range: {
                  from: previous,
                  through,
                  delta: draftDelta(createdAt, resourceUpdatedAt, subject),
                },
                view: aggregateCheckpointView(fixtureView, through),
                resolutions: [
                  {
                    ...original,
                    ...through,
                    id: final.id,
                    nodeId: attachment.nodeId,
                    pushIndex: final.pushIndex,
                    identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                      claims.identity,
                    ),
                    outcome: {
                      _tag: 'Success',
                      success: null,
                      finalizedAt: resourceUpdatedAt,
                    },
                  },
                ],
              });
              previous = through;
              phases.push(record(await stream.next()));
            }
          });
          costs.push(phases);
        }
        expect(costs[0]).toMatchObject(expectedWork);
        expect(costs[1]).toEqual(costs[0]);
      }).pipe(Effect.provideService(CuidFactory, () => Effect.succeed('edit'))),
  );

  // 1. Stage two edits. 2. Install peer work and allocations. 3. Resolve both edits.
  it.effect(
    'Service edits cost the same with unrelated drafts and attachments',
    () =>
      Effect.gen(function* () {
        const costs = [];
        for (const count of [1, 512]) {
          const evaluations: string[] = [];
          const create = makeContract({
            definition: defineServiceContract('create'),
            ...writeSubject(evaluations, 'create'),
          });
          const edit = makeContract({
            definition: defineServiceContract('edit'),
            ...writeSubject(evaluations, 'update'),
          });
          const definition = makeServiceSessionDefinition({
            identity: makeIdentity({ userId: primitives.text() }),
            ...binding,
            ...service,
            models,
            contracts: { create, edit },
          });
          const { durable, optimistic, projection, db } = yield* openProjection(
            serviceSessionRepoDbConfig.tables,
          );
          const bound = {
            ...identity,
            ...service,
            claims: { identity: { userId: 'member' }, identityBindings: {} },
          };
          const node = new ServiceNode(
            nodeDb(durable),
            { identity: bound, lock: makeServiceSessionLock(definition) },
            yield* Effect.promise(() =>
              makeServiceNodeOptimisticView({
                sessionDefinition: definition,
                ...projection,
              }),
            ),
            definition,
          );
          yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
          const stream = observeInstallation<IServiceNodeDelivery>(input =>
            Effect.runSync(
              installServiceNodeView({ db, definition, sessionId, ...input }),
            ),
          );
          const { nodeId } = yield* Effect.promise(() =>
            node.initializePagedStorage(),
          );
          const install = (
            serviceIndex: number,
            dispositionChainHash: string,
            resources: readonly IEncodedResourceShape[],
            resolutions: readonly IServicePushResolution[] = [],
          ) => {
            const checkpoint = { serviceIndex, dispositionChainHash };
            const rows = resources
              .map(resource => ({
                modelName: resource.modelName,
                resourceId: resource.id,
                lastIndex: serviceIndex,
                deleted: false as const,
                resource: JSON.stringify(resource),
              }))
              .sort((left, right) =>
                left.resourceId < right.resourceId ? -1 : 1,
              );
            return node.reconcile({
              ...node.definition,
              nodeId,
              assertCurrent() {
                // The fixture retains the same authenticated Node for every page.
              },
              async readResourceChanges() {
                return {
                  rows,
                  cursor: null,
                  checkpoint,
                  view:
                    serviceCheckpointView('a'.repeat(64), checkpoint) +
                    '0'.repeat(64),
                };
              },
              async readPushResolutions() {
                return { through: serviceIndex, hasMore: false, resolutions };
              },
            });
          };
          yield* Effect.promise(async () => {
            await node.authenticated(bound);
            const initial = baseline(count);
            await install(0, initial.dispositionChainHash, initial.resources);
            const { view } = stream;
            await node.subscribe({ sessionId, requests: () => [], view });
          });

          // 1 — Start counting after snapshot installation.
          expect(db.values(sql`PRAGMA foreign_key_list(attachment)`)).toEqual(
            [],
          );
          const record = yield* observeWork(
            durable,
            optimistic,
            db,
            evaluations,
          );
          const phases = [];
          const commands: IServiceNodeCommand[] = [];
          for (const [contract, subject] of [
            [create, 'A'],
            [edit, 'B'],
          ] as const) {
            const { command } = yield* stageServiceSessionCommandTx({
              db,
              definition,
              contract,
              sessionId,
              claims: bound.claims,
              payload: { subject },
            });
            commands.push(command);
            phases.push(record());
          }
          yield* Effect.promise(async () => {
            // 2 — A peer changes another draft before either allocation.
            await install(
              1,
              peerFinal.dispositionChainHash,
              peerFinal.delta.upserted,
            );
            phases.push(record(await stream.next()));
            for (const command of commands) {
              await node.accept(command);
              phases.push(record(await stream.next()));
            }

            // 3 — A resolves under B. Only the final for B changes the visible subject.
            expect(await node.nextPush()).toMatchObject(firstPush);
            await node.admitted(admission);
            expect(await node.synchronizationProgress()).toMatchObject(
              admittedProgress,
            );
            phases.push(record(await stream.next()));
            const createdAt = new Date(commands[0]!.stagingOutcome.completedAt);
            const updatedAt = new Date(commands[1]!.stagingOutcome.completedAt);
            const resolved = (
              command: IServiceNodeCommand,
              final: typeof firstFinal | typeof secondFinal,
              serviceIndex: number,
              finalizedAt: Date,
            ): IServicePushResolution => ({
              id: final.id,
              nodeId,
              serviceName: bound.serviceName,
              serviceVersion: bound.serviceVersion,
              actorName: command.actorName,
              actorVersion: command.actorVersion,
              identity: bound.claims.identity,
              sessionName: command.sessionName,
              sessionId: command.sessionId,
              sessionIndex: command.sessionIndex,
              pushIndex: final.pushIndex,
              commandName: command.commandName,
              contractVersion: command.contractVersion,
              payload: command.payload,
              serviceIndex,
              dispositionChainHash: final.dispositionChainHash,
              outcome: { _tag: 'Success', success: null, finalizedAt },
            });
            await install(
              2,
              firstFinal.dispositionChainHash,
              draftDelta(createdAt, createdAt, 'A').upserted,
              [resolved(commands[0]!, firstFinal, 2, createdAt)],
            );
            phases.push(record(await stream.next()));
            await install(
              3,
              secondFinal.dispositionChainHash,
              draftDelta(createdAt, updatedAt, 'B!').upserted,
              [resolved(commands[1]!, secondFinal, 3, updatedAt)],
            );
            phases.push(record(await stream.next()));
          });
          costs.push(phases);
        }
        expect(costs[0]).toMatchObject(expectedWork);
        expect(costs[1]).toEqual(costs[0]);
      }).pipe(Effect.provideService(CuidFactory, () => Effect.succeed('edit'))),
  );
});
