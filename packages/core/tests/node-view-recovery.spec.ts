import { assert, describe, expect, it } from '@effect/vitest';
import { makeConnectedAggregateConnection } from '@zerospin/browser/AggregateNode/makeConnectedAggregateConnection';
import * as workerPorts from '@zerospin/browser/Node/acquireWorkerPort';
import { makeOutboxSubscriber } from '@zerospin/browser/outbox/makeOutboxSubscriber';
import { makeSessionCommandHandoff } from '@zerospin/browser/outbox/makeSessionCommandHandoff';
import { makeConnectedServiceConnection } from '@zerospin/browser/ServiceNode/makeConnectedServiceConnection';
import type { IAggregateReplica } from '@zerospin/browser/sessionReplica/replicaConnection';
import { makeStandaloneAggregateConnection } from '@zerospin/browser/StandaloneNode/makeStandaloneAggregateConnection';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import {
  AggregateNode,
  type IAggregateNodeSnapshot,
} from '@zerospin/core/AggregateNode/AggregateNode';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import {
  aggregateNodeCommands,
  aggregateNodeMetadata,
  aggregateSubmissions,
} from '@zerospin/core/AggregateNode/aggregateNodeTables';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import type { IAggregateAttachment } from '@zerospin/core/AggregateNode/stageConfirmedChanges';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import { stageAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import * as operationApplication from '@zerospin/core/contracts/applyOperationTx';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import {
  makeContractReadDb,
  type IContractReadDb,
} from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import { compileSqliteTableDefinition } from '@zerospin/core/drizzle/definition/compileSqliteTableDefinition';
import type {
  ISqliteClient,
  ISqliteDrizzleDb,
} from '@zerospin/core/drizzle/types';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { rebuildConnectedReadTablesTx } from '@zerospin/core/Node/rebuildConnectedReadTables';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import type { IServiceNodeSnapshot } from '@zerospin/core/ServiceNode/ServiceNode';
import { ServiceNodeCommandSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import {
  serviceNodeCommands,
  serviceNodeMetadata,
} from '@zerospin/core/ServiceNode/serviceNodeTables';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { stageServiceSessionCommandTx } from '@zerospin/core/serviceSession/stageServiceSessionCommandTx';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { makeLiveQuery } from '@zerospin/live-query/makeLiveQuery';
import { CuidFactory, primitives } from '@zerospin/shapes';
import { eq, sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as TestClock from 'effect/testing/TestClock';
import { vi } from 'vitest';

import { openMemory, openTestDb } from '../../../tests/support/openTestDb.ts';
import { aggregateCheckpointView } from '../src/aggregateSession/aggregateCheckpointView.ts';

import {
  assignedA,
  assignedB,
  baselineResource,
  counterV1,
  models,
} from './fixtures/recovery/counter.ts';
import { createDraftV1 } from './fixtures/recovery/createDraftV1.ts';
import { editDraftV1 } from './fixtures/recovery/editDraftV1.ts';
import { LegacyServiceNode } from './fixtures/recovery/LegacyServiceNode.ts';
import { openDraftReplica } from './fixtures/recovery/openDraftReplica.ts';
import {
  fixtureView,
  seedPagedAggregateNode,
} from './fixtures/recovery/seedPagedAggregateNode.ts';
import type { IRecoveryNode } from './fixtures/recovery/types.ts';
import { nodeDb, openReplica } from './nodeDb.ts';
const rejectedIncrement = {
  _tag: 'ZerospinError',
  code: 'increment-rejected',
  message: 'Increment rejected',
  status: null,
  extra: null,
} as const;
function failProjectedIncrement(client: ISqliteClient) {
  client.sqlite3.exec(
    client.db,
    `
    CREATE TEMP TRIGGER fail_projected_increment AFTER UPDATE OF amount ON counter
    WHEN NEW.amount = 2 BEGIN SELECT RAISE(ABORT, 'Projection failed replaying B'); END;
  `,
  );
}

const genesisHash = '0'.repeat(64);
const finalHash = '1'.repeat(64);
function trackCounterReads(db: ISqliteDrizzleDb) {
  return Effect.gen(function* () {
    const executions: Record<number, (string | undefined)[]> = {};
    for (const amount of [0, 1, 2]) {
      const results: (string | undefined)[] = [];
      const live = makeLiveQuery({
        client: db.$client,
        read: dependencies => {
          const reader = makeContractReadDb({ db, models, dependencies });
          const row = Effect.runSync(
            reader.findFirst(counterV1, { where: { amount: { eq: amount } } }),
          );
          results.push(row?.id);
          return row;
        },
      });
      const stop = live.subscribe();
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      results.length = 0;
      executions[amount] = results;
    }
    return executions;
  });
}

const projections = {
  counter: {
    model: counterV1,
    fields: ['createdAt', 'updatedAt', 'amount'],
  },
} as const;
const operations = { update: counterV1.operations.update };
const incrementContract = {
  version: 1,
  payload: {},
  result: Schema.Number,
  models: projections,
  operations,
  program: Effect.fn('increment.program')(function* (
    props: IContractProgramInput<
      { db: IContractReadDb<IProjectedReadModels<typeof projections>> },
      typeof operations
    >,
  ) {
    const { db, operations } = props;
    const row = yield* db.findFirst(counterV1, {
      where: { id: { eq: 'cnt_shared' } },
    });
    if (row === undefined) throw new Error('Missing seeded counter');
    yield* operations.update({
      resourceId: row.id,
      attributes: { amount: row.amount + 1 },
    });
    return row.amount + 1;
  }),
} as const;

const sessionId = 'sesn_origin' as const;
const actor = { actorName: 'member', actorVersion: 1, sessionName: 'counter' };
const system = { systemName: 'recovery', ...actor };
const connectionIdentity = {
  ...system,
  apiUrl: 'https://recovery.example',
  publishableKey: 'pub_recovery',
  definitionHash: 'recovery',
};

const aggregateIncrement = makeContract({
  definition: defineAggregateContract('increment'),
  ...incrementContract,
});
const serviceIncrement = makeContract({
  definition: defineServiceContract('increment'),
  ...incrementContract,
});
const aggregateRelease = makeAggregate({
  definition: defineAggregate({ name: 'recovery' }),
  version: 1,
  models,
  contracts: { increment: aggregateIncrement },
  actors: {},
});
const serviceRelease = makeService({
  definition: defineService({ name: 'recovery' }),
  version: 1,
  models,
  contracts: { increment: serviceIncrement },
  actors: {},
});
const aggregateDefinition = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  ...system,
  aggregateName: aggregateRelease.name,
  aggregateVersion: aggregateRelease.version,
  models,
  contracts: aggregateRelease.contracts,
});
const serviceDefinition = makeServiceSessionDefinition({
  identity: makeIdentity({ userId: primitives.text() }),
  ...system,
  serviceName: serviceRelease.name,
  serviceVersion: serviceRelease.version,
  models,
  contracts: serviceRelease.contracts,
});

const original = {
  ...actor,
  sessionId,
  commandName: 'increment',
  contractVersion: 1,
  payload: '{}',
  id: null,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  stagingOutcome: { result: 1, completedAt: '2026-10-26T01:00:00.000Z' },
} as const;
const aggregateBinding = {
  aggregateId: 'recovery',
  aggregateName: 'recovery',
  aggregateVersion: 1,
  claims: {
    aggregateId: 'recovery',
    identity: { userId: 'member' },
    projection: {},
    identityBindings: {},
  },
};
const serviceBinding = {
  serviceName: 'recovery',
  claims: { identity: { userId: 'member' }, identityBindings: {} },
};
const aggregateInput = { ...original, ...aggregateBinding };
const serviceInput = { ...original, ...serviceBinding };

const snapshot = { _tag: 'Snapshot', generation: 0 } as const;
const baseline = {
  dispositionChainHash: genesisHash,
  resolvedThrough: 0,
  resources: [baselineResource],
};
const emptyView = {
  ...snapshot,
  state: {
    localAvailability: 'available',
    authentication: 'remembered',
    synchronization: 'offline',
    blockedWork: false,
    admissionRejection: null,
    failure: null,
  },
  nodeIndex: 0,
  pushIndex: 0,
  outcomeIndex: 0,
  resources: [baselineResource],
  commandCoverage: [],
} as const;
const initialMetadata = {
  nodeId: 'node_shared',
  sessionKey: 'recovery',
  admittedThroughPushIndex: 0,
  pushPaused: false,
  dispositionChainHash: genesisHash,
};
const counterSnapshot = {
  ...emptyView,
  identity: { ...connectionIdentity, ...aggregateBinding },
  metadata: { ...initialMetadata, aggregateId: 'recovery', aggregateIndex: 0 },
};
const serviceIdentity = {
  ...connectionIdentity,
  ...serviceBinding,
  serviceVersion: 1,
};
const serviceSnapshot = {
  ...emptyView,
  identity: serviceIdentity,
  metadata: { ...initialMetadata, serviceIndex: 0 },
};

const withIds = Effect.provideService(CuidFactory, () =>
  Effect.succeed('increment'),
);
const noReads = { 0: [], 1: [], 2: [] };
const unallocated = {
  sessionIndex: 1,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
};
const firstAllocation = {
  sessionId,
  sessionIndex: 1,
  commandName: 'increment',
  nodeId: 'node_shared',
  nodeIndex: 1,
  pushIndex: 1,
  resolution: null,
};

function openAggregate() {
  return Effect.gen(function* () {
    const definition = aggregateDefinition;
    const storage = yield* openTestDb({});
    const db = nodeDb(storage.db.$client);
    const context = yield* Effect.context<never>();
    const create = (
      sessionDefinition: IAggregateSessionDefinition = definition,
    ) =>
      Effect.gen(function* () {
        const projection = yield* Effect.promise(openMemory);
        const view = yield* Effect.promise(() =>
          makeAggregateNodeOptimisticView({
            sessionDefinition: definition,
            openMemory: () => Promise.resolve(projection),
            runSync: Effect.runSyncWith(context),
          }),
        );
        const node = new AggregateNode(
          db,
          {
            identity: counterSnapshot.identity,
            lock: makeAggregateSessionLock(definition),
          },
          view,
          sessionDefinition,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
        return { node, projection };
      });
    const { node, projection } = yield* create();
    const attachment = yield* Effect.promise(() =>
      seedPagedAggregateNode(node, baseline.resources),
    );
    const read = async () => ({
      commands: await db
        .select()
        .from(aggregateSubmissions)
        .orderBy(aggregateSubmissions.nodeIndex),
      metadata: await db.select().from(aggregateNodeMetadata),
      resources: await db.select().from(counterV1.drizzleSchema),
    });
    return { node, projection, attachment, create, definition, read };
  });
}

function serviceStorage() {
  return Effect.gen(function* () {
    const definition = serviceDefinition;
    const storage = yield* openTestDb({});
    const db = nodeDb(storage.db.$client);
    const context = yield* Effect.context<never>();
    const create = () =>
      Effect.gen(function* () {
        const projection = yield* Effect.promise(openMemory);
        const view = yield* Effect.promise(() =>
          makeServiceNodeOptimisticView({
            sessionDefinition: definition,
            openMemory: () => Promise.resolve(projection),
            runSync: Effect.runSyncWith(context),
          }),
        );
        const node = new LegacyServiceNode(
          db,
          {
            identity: serviceIdentity,
            lock: makeServiceSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
        return { node, projection };
      });
    const read = async () => ({
      commands: await db
        .select()
        .from(serviceNodeCommands)
        .orderBy(serviceNodeCommands.nodeIndex),
      metadata: await db.select().from(serviceNodeMetadata),
      resources: await db.select().from(counterV1.drizzleSchema),
    });

    return { create, read };
  });
}

function openService() {
  return Effect.gen(function* () {
    const { create, read } = yield* serviceStorage();
    const { node, projection } = yield* create();
    yield* Effect.promise(() => node.initializeConnectedStorage());
    yield* Effect.promise(() =>
      node.initializeBaseline({ ...baseline, serviceIndex: 0 }),
    );
    return { node, projection, create, read };
  });
}

function readAggregateReplica(db: ISqliteDrizzleDb) {
  const { commands, sessionMetadata } = aggregateSessionRepoDbConfig.schema;
  return {
    commands: db.select().from(commands).orderBy(commands.sessionIndex).all(),
    metadata: db.select().from(sessionMetadata).all(),
    resources: db.select().from(counterV1.drizzleSchema).all(),
  };
}

function readServiceReplica(db: ISqliteDrizzleDb) {
  const { commands, serviceSessionMetadata } =
    serviceSessionRepoDbConfig.schema;
  return {
    commands: db.select().from(commands).orderBy(commands.sessionIndex).all(),
    metadata: db.select().from(serviceSessionMetadata).all(),
    resources: db.select().from(counterV1.drizzleSchema).all(),
  };
}

describe('Aggregate Session checkpoint recovery', () => {
  /*
   * 1. Deliver both offline originals before the create is refused.
   * 2. Reopen with only the edit pending at its original position.
   * 3. Replay on a newly visible draft and resolve the edit independently.
   */
  it.effect(
    'reopens a rejected create with its dependent edit still at push 2',
    () =>
      Effect.gen(function* () {
        const { node, attachment, openNode, replica, staging, staged } =
          yield* openDraftReplica('alice');
        yield* stageAggregateSessionCommandTx(replica.db, {
          ...staging,
          contractName: 'createDraft',
          contract: createDraftV1,
          payload: { folderId: 'fld_bob' },
        });
        yield* stageAggregateSessionCommandTx(replica.db, {
          ...staging,
          contractName: 'editDraft',
          contract: editDraftV1,
          payload: { subject: ' Offline ', link: null },
        });
        const create = staged[0]!;
        const edit = staged[1]!;
        // 1 — The Node owns both predictions when the first outcome arrives.
        const first = yield* Effect.promise(() => node.accept(create));
        // A local clock value could replay as a different instant on another device.
        yield* Effect.promise(async () => {
          const payload = {
            ...JSON.parse(edit.payload),
            editedAt: '2026-12-25T12:00:00',
          };
          await expect(
            node.accept({ ...edit, payload: JSON.stringify(payload) }),
          ).rejects.toMatchObject({
            code: 'node-command-invalid',
          });
        });
        const second = yield* Effect.promise(() => node.accept(edit));
        expect(second).toMatchObject({
          nodeId: first.nodeId,
          sessionIndex: 2,
          nodeIndex: first.nodeIndex + 1,
          pushIndex: 2,
        });
        expect(JSON.parse(edit.payload)).toEqual({
          editorId: 'alice',
          subject: ' Offline ',
          editedAt: new Date(0).toISOString(),
          link: null,
        });
        const failure = {
          _tag: 'ZerospinError',
          code: 'operation-row-not-found',
          message: 'Cannot apply create operation on missing row "dft_one"',
          status: null,
          extra: { modelName: 'draft', resourceId: 'dft_one' },
        } as const;
        yield* Effect.promise(async () => {
          expect((await node.snapshot()).resources).toMatchObject([
            { subject: 'Offline' },
          ]);
          const through = {
            aggregateIndex: 1,
            dispositionChainHash: finalHash,
          };
          const {
            claims,
            nodeIndex: _nodeIndex,
            stagingOutcome: _staging,
            ...original
          } = create;
          await node.receiveRange(attachment, {
            range: {
              from: { aggregateIndex: 0, dispositionChainHash: '0'.repeat(64) },
              through,
              delta: { upserted: [], deleted: [] },
            },
            view: aggregateCheckpointView(fixtureView, through),
            resolutions: [
              {
                ...original,
                ...through,
                id: assignedA,
                nodeId: first.nodeId,
                pushIndex: first.pushIndex,
                identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                  claims.identity,
                ),
                outcome: { _tag: 'Failure', failure, finalizedAt: new Date(1) },
              },
            ],
          });
          expect((await node.snapshot()).resources).toEqual([]);
          await node.close();
        });

        // 2 — A cold rebuild keeps the edit even without a visible draft.
        const reopened = yield* openNode;
        yield* Effect.promise(async () => {
          await reopened.initializePagedStorage(false);
          await reopened.authenticated(reopened.definition.identity);
          const recovered = await reopened.snapshot({
            pendingCommands: staged,
          });
          expect(recovered).toMatchObject({
            resources: [],
            pushIndex: 2,
            outcomeIndex: 1,
            commandCoverage: [
              {
                ...first,
                resolution: { id: assignedA, aggregateIndex: 1, failure },
              },
              { ...second, resolution: null },
            ],
          });
          expect(await reopened.nextPush()).toEqual({ ...edit, ...second });
          expect(await reopened.accept(edit)).toEqual(second);

          // 3 — A peer creates the draft before the edit resolves.
          const draft = {
            modelName: 'draft',
            version: 1,
            id: 'dft_one',
            folderId: 'fld_alice',
            subject: 'Online',
            createdAt: new Date(0),
            updatedAt: new Date(0),
          };
          const peer = {
            aggregateIndex: 2,
            dispositionChainHash: foreignFinal.dispositionChainHash,
          };
          await reopened.receiveRange(attachment, {
            range: {
              from: { aggregateIndex: 1, dispositionChainHash: finalHash },
              through: peer,
              delta: { upserted: [draft], deleted: [] },
            },
            view: aggregateCheckpointView(fixtureView, peer),
            resolutions: [],
          });
          expect((await reopened.snapshot()).resources).toMatchObject([
            { subject: 'Offline' },
          ]);
          expect(await reopened.nextPush()).toEqual({ ...edit, ...second });
          const committed = {
            ...draft,
            subject: 'Offline',
            updatedAt: new Date(3000),
          };
          const through = {
            aggregateIndex: 3,
            dispositionChainHash: '3'.repeat(64),
          };
          const {
            claims,
            nodeIndex: _nodeIndex,
            stagingOutcome: _staging,
            ...original
          } = edit;
          await reopened.receiveRange(attachment, {
            range: {
              from: peer,
              through,
              delta: { upserted: [committed], deleted: [] },
            },
            view: aggregateCheckpointView(fixtureView, through),
            resolutions: [
              {
                ...original,
                ...through,
                id: assignedB,
                nodeId: second.nodeId,
                pushIndex: second.pushIndex,
                identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                  claims.identity,
                ),
                outcome: {
                  _tag: 'Success',
                  success: null,
                  finalizedAt: new Date(3000),
                },
              },
            ],
          });
          const resolved = await reopened.snapshot({ pendingCommands: [edit] });
          expect(resolved.resources).toEqual([committed]);
          expect(resolved.outcomeIndex).toBe(2);
          expect(resolved.commandCoverage).toEqual([
            {
              ...second,
              commandName: 'editDraft',
              resolution: {
                id: assignedB,
                commandName: 'editDraft',
                aggregateIndex: 3,
                failure: null,
              },
            },
          ]);
          expect(await reopened.nextPush()).toBeNull();
        });
      }).pipe(withIds),
  );

  const replicaSetup = Effect.gen(function* () {
    const db = yield* openReplica(models, aggregateSessionRepoDbConfig.tables);
    return { db, definition: aggregateDefinition, sessionId };
  });
  const current = {
    ...counterSnapshot,
    generation: 1,
    nodeIndex: 4,
    pushIndex: 2,
    outcomeIndex: 1,
    metadata: {
      ...counterSnapshot.metadata,
      admittedThroughPushIndex: 1,
      aggregateIndex: 3,
      dispositionChainHash: finalHash,
    },
  };
  const empty = { upserted: [], deleted: [] };
  const delta = {
    ...current,
    _tag: 'Delta',
    afterNodeIndex: 4,
    metadata: { ...current.metadata, admittedThroughPushIndex: 2 },
    outcomeIndex: 2,
    delta: { upserted: [{ ...baselineResource, amount: 1 }], deleted: [] },
  } as const;

  /*
   * 1. Start a generation ahead of a historical final.
   * 2. Append the final, then ask for recapture on a stale prefix.
   */
  it.effect(
    'appends a historical final without moving the checkpoint and returns gap for an older prefix',
    () =>
      Effect.gen(function* () {
        const replica = yield* replicaSetup;
        const { db } = replica;
        // 1 — Only three appends have arrived when the new snapshot is taken.
        const previous = yield* installAggregateNodeView({
          ...replica,
          delivery: counterSnapshot,
        });
        const recovered = yield* installAggregateNodeView({
          ...replica,
          installed: previous,
          delivery: { ...current, nodeIndex: 3 },
        });
        // 2 — The fourth append is already covered by Aggregate position three.
        const installed = yield* installAggregateNodeView({
          ...replica,
          installed: recovered,
          delivery: {
            ...current,
            _tag: 'Delta',
            afterNodeIndex: 3,
            delta: empty,
          },
        });
        if (installed === 'gap') throw new Error('Expected a historical final');
        const before = readAggregateReplica(db);
        expect(before.metadata).toMatchObject([
          {
            afterNodeIndex: 4,
            aggregateIndex: 3,
            dispositionChainHash: finalHash,
          },
        ]);
        const reads = yield* trackCounterReads(db);
        expect(
          yield* installAggregateNodeView({
            ...replica,
            installed,
            delivery: { ...delta, afterNodeIndex: 3 },
          }),
        ).toBe('gap');
        expect(readAggregateReplica(db)).toEqual(before);
        expect(reads).toEqual(noReads);
      }),
  );

  const identity = 'session-snapshot-identity-conflict';
  const checkpoint = 'session-snapshot-checkpoint-conflict';
  const advanced = {
    ...delta.metadata,
    aggregateIndex: 4,
    dispositionChainHash: '4'.repeat(64),
  };
  const { metadata } = delta;
  const claims = { ...current.identity.claims, admin: true };
  const anotherNode = { ...metadata, nodeId: 'node_other' };
  const anotherSession = { ...metadata, sessionKey: 'other' };
  const changedHash = { ...metadata, dispositionChainHash: genesisHash };
  // At position four only push two is unresolved. A new final needs another append.
  for (const [name, code, delivery] of [
    [
      'changed claims',
      identity,
      { ...delta, identity: { ...current.identity, claims } },
    ],
    ['another Node', identity, { ...delta, metadata: anotherNode }],
    ['another Session key', identity, { ...delta, metadata: anotherSession }],
    ['an older snapshot generation', identity, { ...current, generation: 0 }],
    ['a newer delta generation', identity, { ...delta, generation: 2 }],
    ['a changed hash', checkpoint, { ...delta, metadata: changedHash }],
    ['an unresolved gap', checkpoint, { ...delta, outcomeIndex: 1 }],
    [
      'a snapshot ahead of history',
      checkpoint,
      { ...current, metadata: advanced },
    ],
    [
      'a delta ahead of history',
      checkpoint,
      { ...delta, metadata: advanced, delta: empty },
    ],
  ] as const) {
    it.effect(`refuses ${name} without publishing`, () =>
      Effect.gen(function* () {
        const replica = yield* replicaSetup;
        const { db } = replica;
        const installed = yield* installAggregateNodeView({
          ...replica,
          delivery: current,
        });
        const before = readAggregateReplica(db);
        const reads = yield* trackCounterReads(db);
        const refused = yield* installAggregateNodeView({
          ...replica,
          installed,
          delivery,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        expect(readAggregateReplica(db)).toEqual(before);
        expect(reads).toEqual(noReads);
      }),
    );
  }

  it.effect('refuses to reuse a final already matched to a push', () =>
    Effect.gen(function* () {
      const replica = yield* replicaSetup;
      const { db } = replica;
      const installed = yield* installAggregateNodeView({
        ...replica,
        delivery: current,
      });
      // Both finals resolve pushes 1 and 2. Only originals 3 and 4 were appended.
      const bound = {
        ...current,
        nodeIndex: 6,
        pushIndex: 4,
        outcomeIndex: 2,
        metadata: { ...current.metadata, admittedThroughPushIndex: 4 },
      };
      const reads = yield* trackCounterReads(db);
      const prefix = yield* installAggregateNodeView({
        ...replica,
        installed,
        delivery: bound,
      });
      const before = readAggregateReplica(db);
      const reused = yield* installAggregateNodeView({
        ...replica,
        installed: prefix,
        delivery: {
          ...bound,
          _tag: 'Delta',
          afterNodeIndex: 6,
          delta: delta.delta,
        },
      }).pipe(Effect.exit);
      expect(Exit.findErrorOption(reused)).toMatchObject({
        value: { code: checkpoint },
      });
      expect(readAggregateReplica(db)).toEqual(before);
      expect(reads).toEqual(noReads);
    }),
  );

  const secondAllocation = {
    ...firstAllocation,
    sessionIndex: 2,
    nodeIndex: 2,
    pushIndex: 2,
  };
  const resolution = {
    id: assignedA,
    commandName: 'increment',
    aggregateIndex: 1,
    failure: null,
  };
  const finalA = { ...firstAllocation, resolution };
  const finalB = {
    ...secondAllocation,
    resolution: { ...resolution, id: assignedB, aggregateIndex: 2 },
  };
  const final = {
    ...counterSnapshot,
    _tag: 'Delta' as const,
    pushIndex: 2,
    afterNodeIndex: 2,
    nodeIndex: 4,
    outcomeIndex: 2,
    metadata: {
      ...counterSnapshot.metadata,
      aggregateIndex: 2,
      admittedThroughPushIndex: 2,
      dispositionChainHash: finalHash,
    },
    delta: { upserted: [], deleted: [] },
    commandCoverage: [finalA, finalB],
  };

  const partition = 'session-snapshot-pending-partition-invalid';
  const invalidFinal = 'session-snapshot-receipt-invalid';
  const sameId = { ...finalB.resolution, id: assignedA };
  it.effect.each([
    {
      name: 'truncated outcome prefix',
      code: invalidFinal,
      change: { outcomeIndex: 1 },
    },
    {
      name: 'repeated final id',
      code: invalidFinal,
      change: { commandCoverage: [finalA, { ...finalB, resolution: sameId }] },
    },
    {
      name: 'changed allocation',
      code: 'session-staged-coordinate-conflict',
      change: { commandCoverage: [finalA, { ...finalB, pushIndex: 1 }] },
    },
    {
      name: 'duplicate A',
      code: partition,
      change: { commandCoverage: [finalA, finalA] },
    },
    {
      name: 'foreign Session',
      code: partition,
      change: {
        commandCoverage: [finalA, { ...finalB, sessionId: 'sesn_other' }],
      },
    },
    {
      name: 'changed command name',
      code: partition,
      change: {
        commandCoverage: [finalA, { ...finalB, commandName: 'other' }],
      },
    },
    {
      name: 'unrequested command',
      code: partition,
      change: {
        commandCoverage: [
          finalA,
          finalB,
          { ...secondAllocation, sessionIndex: 3 },
        ],
      },
    },
  ] as const)('refuses a coalesced final with $name', ({ code, change }) =>
    Effect.gen(function* () {
      const { replica, initialized } = yield* openAggregateOrigin();
      const { db } = replica;
      const increment = {
        initialized,
        contractName: 'increment',
        contract: aggregateIncrement,
        payload: {},
      };
      yield* stageAggregateSessionCommandTx(db, increment);
      yield* stageAggregateSessionCommandTx(db, increment);
      const installed = yield* installAggregateNodeView({
        ...replica,
        delivery: {
          ...counterSnapshot,
          nodeIndex: 2,
          pushIndex: 2,
          commandCoverage: [firstAllocation, secondAllocation],
          resources: [{ ...baselineResource, amount: 2 }],
        },
      });
      const before = readAggregateReplica(db);
      const reads = yield* trackCounterReads(db);
      const refused = yield* installAggregateNodeView({
        ...replica,
        installed,
        delivery: { ...final, ...change },
      }).pipe(Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({ value: { code } });
      expect(readAggregateReplica(db)).toEqual(before);
      expect(reads).toEqual(noReads);
    }).pipe(withIds),
  );

  /*
   * 1. Stage B while the Node delivery covering A is in flight.
   * 2. Reject a bad resource, then install A and replay B once.
   * 3. Transfer B and settle both commands with no net resource change.
   */
  it.effect(
    'transfers each Aggregate prediction once and installs a coalesced final without visible changes',
    () =>
      Effect.gen(function* () {
        // 1 — Both edits are visible before either delivery arrives.
        const queries: string[] = [];
        const { replica, installed, initialized } = yield* openAggregateOrigin(
          counterSnapshot,
          {
            logQuery: query => queries.push(query),
          },
        );
        const { db } = replica;
        const increment = {
          initialized,
          contractName: 'increment',
          contract: aggregateIncrement,
          payload: {},
        };
        const stagedA = yield* stageAggregateSessionCommandTx(db, increment);
        const rowA = {
          ...baselineResource,
          amount: 1,
          updatedAt: stagedA.stagingOutcome.completedAt,
        };
        const first = {
          ...counterSnapshot,
          _tag: 'Delta',
          afterNodeIndex: 0,
          nodeIndex: 1,
          pushIndex: 1,
          delta: { upserted: [rowA], deleted: [] },
          commandCoverage: [firstAllocation],
        } as const;
        const stagedB = yield* stageAggregateSessionCommandTx(db, increment);
        const staged = readAggregateReplica(db);
        const [a, b] = staged.commands;
        const reads = yield* trackCounterReads(db);
        const unchanged = yield* installAggregateNodeView({
          ...replica,
          installed,
          delivery: {
            ...counterSnapshot,
            _tag: 'Delta',
            afterNodeIndex: 0,
            delta: { upserted: [], deleted: [] },
          },
        });
        if (unchanged === 'gap') throw new Error('Expected unchanged prefix');
        expect(staged.resources).toMatchObject([{ amount: 2 }]);
        expect(readAggregateReplica(db)).toEqual(staged);
        // 2 — A failed row installation must also roll back undo.
        const refusedRow = yield* installAggregateNodeView({
          ...replica,
          installed: unchanged,
          delivery: {
            ...first,
            delta: {
              upserted: [{ ...baselineResource, version: 2 }],
              deleted: [],
            },
          },
        }).pipe(Effect.exit);
        expect(Exit.findDefect(refusedRow)).toMatchObject({
          success: { code: 'node-resource-model-invalid' },
        });
        expect(readAggregateReplica(db)).toEqual(staged);
        const reversed = yield* installAggregateNodeView({
          ...replica,
          installed: unchanged,
          delivery: {
            ...first,
            nodeIndex: 4,
            pushIndex: 2,
            metadata: {
              ...first.metadata,
              aggregateIndex: 2,
              dispositionChainHash: finalHash,
            },
            commandCoverage: [
              { ...firstAllocation, nodeIndex: 2, pushIndex: 2 },
              {
                ...firstAllocation,
                sessionIndex: 2,
                nodeIndex: 3,
                pushIndex: 1,
              },
            ],
          },
        }).pipe(Effect.exit);
        const coordinateConflict = {
          value: { code: 'session-staged-coordinate-conflict' },
        };
        expect(Exit.findErrorOption(reversed)).toMatchObject(
          coordinateConflict,
        );
        expect(readAggregateReplica(db)).toEqual(staged);
        queries.length = 0;
        const coveredA = yield* installAggregateNodeView({
          ...replica,
          installed: unchanged,
          delivery: first,
        });
        const counterReads = queries.filter(query =>
          /^select .* from ["`]?counter/i.test(query),
        );
        expect(counterReads.length).toBeGreaterThan(0);
        expect(counterReads.every(query => / where /i.test(query))).toBe(true);
        if (coveredA === 'gap') throw new Error('Expected contiguous A');
        const allocatedA = {
          ...a,
          nodeId: firstAllocation.nodeId,
          nodeIndex: 1,
          pushIndex: 1,
          inverseOperations: null,
        };
        const afterA = readAggregateReplica(db);
        expect(afterA.commands).toEqual([allocatedA, b]);
        expect(afterA.resources).toMatchObject([{ amount: 2 }]);
        // 3 — The Node now covers both edits and can resolve them together.
        const rowB = {
          ...baselineResource,
          amount: 2,
          updatedAt: stagedB.stagingOutcome.completedAt,
        };
        const second = {
          ...first,
          afterNodeIndex: 1,
          nodeIndex: 2,
          pushIndex: 2,
          delta: { upserted: [rowB], deleted: [] },
          commandCoverage: [secondAllocation],
        };
        const impossible = yield* installAggregateNodeView({
          ...replica,
          installed: coveredA,
          delivery: {
            ...second,
            nodeIndex: 3,
            pushIndex: 3,
            commandCoverage: [{ ...secondAllocation, nodeIndex: 3 }],
          },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(impossible)).toMatchObject(
          coordinateConflict,
        );
        expect(readAggregateReplica(db)).toEqual(afterA);
        const coveredB = yield* installAggregateNodeView({
          ...replica,
          installed: coveredA,
          delivery: second,
        });
        if (coveredB === 'gap') throw new Error('Expected contiguous B');
        const afterB = readAggregateReplica(db);
        const allocatedB = {
          ...b,
          nodeId: firstAllocation.nodeId,
          nodeIndex: 2,
          pushIndex: 2,
          inverseOperations: null,
        };
        expect(afterB.commands).toEqual([allocatedA, allocatedB]);
        expect(afterB.metadata).toMatchObject([
          { afterNodeIndex: 2, aggregateIndex: 0 },
        ]);
        yield* installAggregateNodeView({
          ...replica,
          installed: coveredB,
          delivery: final,
        });
        const settled = readAggregateReplica(db);
        expect(settled.commands).toEqual([
          { ...allocatedA, aggregateIndex: 1 },
          { ...allocatedB, aggregateIndex: 2 },
        ]);
        expect(settled.metadata).toEqual([
          {
            sessionId,
            lastSessionIndex: 2,
            afterNodeIndex: 4,
            aggregateIndex: 2,
            dispositionChainHash: finalHash,
          },
        ]);
        expect(settled.resources).toMatchObject([{ amount: 2 }]);
        expect(reads).toEqual(noReads);
      }).pipe(withIds),
  );
});

describe('Connected Node read tables', () => {
  it.effect(
    'moves a named read index between two tables on offline reopen',
    () =>
      Effect.gen(function* () {
        const storage = yield* openTestDb({});
        const db = nodeDb(storage.db.$client);
        const index = {
          name: 'by_amount',
          columns: ['amount'] as const,
          unique: false,
        };
        const declare = (indexOwner: 'counter' | 'archive') => {
          const model = (
            name: 'counter' | 'archive',
            abbreviation: 'cnt' | 'arc',
          ) =>
            makeModel({
              definition: defineModel({ name, abbreviation }),
              version: 1,
              attributes: { amount: primitives.integer() },
              indexes: name === indexOwner ? [index] : [],
            });
          const counter = model('counter', 'cnt');
          const archive = model('archive', 'arc');
          const tables = {
            counter: counter.drizzleSchema,
            archive: archive.drizzleSchema,
          };
          return {
            db,
            sessionDefinition: { models: { counter, archive } },
            tables,
            definitions: Object.values(tables).map(table =>
              compileSqliteTableDefinition(table),
            ),
            nodeId: 'producer',
            positionColumn: 'aggregateIndex' as const,
            position: 0,
            dispositionChainHash: genesisHash,
            readOriginalProgress: async () => ({
              pushIndex: 0,
              outcomeIndex: 0,
            }),
            readResources: async () => [],
          };
        };
        yield* Effect.promise(async () => {
          const { createTable } = compileSqliteTableDefinition(
            aggregateNodeCommands,
          );
          await db.run(sql.raw(createTable));
          await db.transaction(() =>
            rebuildConnectedReadTablesTx({
              ...declare('archive'),
              fresh: { ...baseline, position: 0 },
            }),
          );
          const owner = sql`SELECT tbl_name FROM sqlite_master WHERE type = 'index' AND name = 'by_amount'`;
          expect(await db.values(owner)).toEqual([['archive']]);
          await db.transaction(() =>
            rebuildConnectedReadTablesTx(declare('counter')),
          );
          expect(await db.values(owner)).toEqual([['counter']]);
          expect(await db.values(sql`SELECT id, amount FROM counter`)).toEqual([
            ['cnt_shared', 0],
          ]);
        });
      }),
  );
});

const actorMismatches = [
  { field: 'actorName', changed: { actorName: 'another' } },
  { field: 'actorVersion', changed: { actorVersion: 2 } },
  { field: 'sessionName', changed: { sessionName: 'another' } },
];
const aggregateMismatches = [
  { field: 'aggregateName', changed: { aggregateName: 'another' } },
  { field: 'aggregateVersion', changed: { aggregateVersion: 2 } },
  ...actorMismatches,
];
const serviceMismatches = [
  { field: 'serviceName', changed: { serviceName: 'another' } },
  ...actorMismatches,
];
const retainedConflicts = [
  { field: 'id', changed: { id: assignedB } },
  { field: 'nodeId', changed: { nodeId: 'node_another' } },
  { field: 'nodeIndex', changed: { nodeIndex: 2 } },
  { field: 'pushIndex', changed: { pushIndex: 2 } },
];
const foreignResource = {
  ...baselineResource,
  amount: 1,
  updatedAt: new Date(baselineResource.updatedAt.getTime() + 1000),
};
const foreignFinal = {
  id: 'cmd_foreign',
  commandName: 'increment',
  dispositionChainHash: '2'.repeat(64),
  failure: null,
  delta: { upserted: [foreignResource], deleted: [] },
} as const;
const rejectedA = {
  pushIndex: 1,
  id: assignedA,
  commandName: 'increment',
  dispositionChainHash: finalHash,
  failure: rejectedIncrement,
  delta: { upserted: [], deleted: [] },
};
const firstAggregateCheckpoint = {
  aggregateIndex: 1,
  dispositionChainHash: finalHash,
};

function rejectedAggregatePush(command: IAggregateNodeCommand, nodeId: string) {
  const {
    claims,
    nodeIndex: _nodeIndex,
    stagingOutcome: _staging,
    ...encoded
  } = command;
  return {
    ...encoded,
    ...firstAggregateCheckpoint,
    id: assignedA,
    nodeId,
    pushIndex: 1,
    identity: Schema.decodeUnknownSync(Schema.JsonObject)(claims.identity),
    outcome: {
      _tag: 'Failure' as const,
      failure: rejectedIncrement,
      finalizedAt: new Date(5),
    },
  };
}

const rejectedService = {
  ...rejectedA,
  serviceIndex: 1,
  outcome: {
    _tag: 'Failure' as const,
    failure: rejectedIncrement,
    finalizedAt: new Date(5),
  },
};
const lastIndex = Number.MAX_SAFE_INTEGER - 1;
function openAggregateOrigin(
  initial: IAggregateNodeSnapshot = counterSnapshot,
  logger: false | { logQuery(query: string): void } = false,
) {
  return Effect.gen(function* () {
    const definition = aggregateDefinition;
    const db = yield* openReplica(
      models,
      aggregateSessionRepoDbConfig.tables,
      logger,
    );
    const replica = { db, definition, sessionId };
    const installed = yield* installAggregateNodeView({
      ...replica,
      delivery: { ...snapshot, ...initial },
    });
    const initialized = yield* makeInitializedAggregateSession({
      sessionDefinition: definition,
      db,
      admitted: { ...initial.identity, sessionId },
    });
    return { replica, installed, initialized };
  });
}

function openServiceOrigin(initial: IServiceNodeSnapshot = serviceSnapshot) {
  return Effect.gen(function* () {
    const definition = serviceDefinition;
    const db = yield* openReplica(models, serviceSessionRepoDbConfig.tables);
    const replica = { db, definition, sessionId };
    yield* installServiceNodeView({
      ...replica,
      delivery: { ...snapshot, ...initial },
    });
    return { replica, claims: initial.identity.claims };
  });
}

function openServiceProducer() {
  return Effect.gen(function* () {
    const { create, read } = yield* serviceStorage();
    const { node } = yield* create();
    yield* Effect.promise(() => node.initialize());
    yield* Effect.promise(() =>
      node.initializeBaseline({ ...baseline, serviceIndex: 0 }),
    );
    return { node, read };
  });
}

type IStorage = {
  node: IRecoveryNode;
  attachment?: IAggregateAttachment;
  projection: ISqliteClient;
  read: Effect.Success<
    ReturnType<typeof openAggregate | typeof openService>
  >['read'];
  create(): Effect.Effect<{ node: IRecoveryNode }, unknown, Scope.Scope>;
};

const connectedNodes = [
  {
    name: 'AggregateNode',
    open: openAggregate,
    openProducer: openAggregate,
    input: aggregateInput,
    commands: aggregateSubmissions,
    schema: AggregateNodeCommandSchema,
    index: 'aggregateIndex',
    mismatches: [
      ...aggregateMismatches,
      { field: 'aggregateId', changed: { aggregateId: 'another' } },
      {
        field: 'identity',
        changed: {
          claims: {
            ...aggregateBinding.claims,
            identity: { userId: 'another' },
          },
        },
      },
    ],
    rejected: { ...rejectedA, aggregateIndex: 1 },
    foreign: { ...foreignFinal, aggregateIndex: 2 },
    next: { aggregateIndex: 3 },
  },
  {
    name: 'ServiceNode',
    open: openService,
    openProducer: openServiceProducer,
    input: serviceInput,
    commands: serviceNodeCommands,
    schema: ServiceNodeCommandSchema,
    index: 'serviceIndex',
    mismatches: [
      ...serviceMismatches,
      {
        field: 'identity',
        changed: {
          claims: { ...serviceBinding.claims, identity: { userId: 'another' } },
        },
      },
    ],
    rejected: rejectedService,
    foreign: { ...foreignFinal, serviceIndex: 2 },
    next: { serviceIndex: 3 },
  },
] as const;

describe.each(connectedNodes)('$name', setup => {
  const { input, commands, schema, index, mismatches } = setup;
  const open: () => Effect.Effect<IStorage, unknown, Scope.Scope> = setup.open;
  it.effect.each([...mismatches])(
    'refuses a fresh command with different $field',
    ({ changed }) =>
      Effect.gen(function* () {
        const { node, read } = yield* open();
        const command = { ...input, sessionIndex: 1, ...changed };
        yield* Effect.promise(async () => {
          const before = await read();
          await expect(node.accept(command)).rejects.toMatchObject({
            code: 'node-command-identity-mismatch',
          });
          expect(await read()).toEqual(before);
        });
      }),
  );

  it.effect.each([
    { field: 'contractVersion', changed: { contractVersion: 2 } },
    { field: 'commandName', changed: { commandName: 'toString' } },
  ])('refuses an undeclared $field', ({ changed }) =>
    Effect.gen(function* () {
      const { node, read } = yield* open();
      yield* Effect.promise(async () => {
        const before = await read();
        await expect(
          node.accept({ ...input, sessionIndex: 1, ...changed }),
        ).rejects.toMatchObject({
          code: 'node-command-contract-mismatch',
        });
        expect(await read()).toEqual(before);
      });
    }),
  );

  it.effect(
    'refuses a changed staging time without replacing the retained input',
    () =>
      Effect.gen(function* () {
        const { node, read } = yield* open();
        const command = { ...input, sessionIndex: 1 };
        yield* Effect.promise(async () => {
          await node.accept(command);
          const captured = await node.snapshot({ pendingCommands: [command] });
          const before = await read();
          await expect(
            node.accept({
              ...command,
              stagingOutcome: {
                ...command.stagingOutcome,
                completedAt: '2026-10-26T01:00:00.001Z',
              },
            }),
          ).rejects.toMatchObject({ code: 'node-command-input-conflict' });
          expect(await read()).toEqual(before);
          expect(await node.snapshot({ pendingCommands: [command] })).toEqual(
            captured,
          );
        });
      }),
  );

  it.effect(
    'reuses a known allocation but refuses a missing acknowledged command',
    () =>
      Effect.gen(function* () {
        const { node, read } = yield* open();
        const command = { ...input, sessionIndex: 1 };
        yield* Effect.promise(async () => {
          const allocation = await node.accept(command);
          const allocated = { ...command, ...allocation };
          const captured = await node.snapshot({ pendingCommands: [command] });
          const before = await read();
          expect(await node.accept(allocated)).toEqual(allocation);
          expect(await node.snapshot({ pendingCommands: [allocated] })).toEqual(
            captured,
          );
          await expect(
            node.accept({ ...allocated, sessionIndex: 2 }),
          ).rejects.toMatchObject({
            code: 'session-snapshot-acknowledged-command-missing',
          });
          expect(await read()).toEqual(before);
        });
      }),
  );

  it.effect.each(retainedConflicts)(
    'refuses a conflicting retained $field',
    ({ changed }) =>
      Effect.gen(function* () {
        const { node, read } = yield* open();
        const command = { ...input, sessionIndex: 1 };
        yield* Effect.promise(async () => {
          const allocation = await node.accept(command);
          await node.admitted({
            admission: { _tag: 'Admitted', id: assignedA },
            pushIndex: 1,
          });
          const before = await read();
          await expect(
            node.accept({
              ...command,
              ...allocation,
              id: assignedA,
              ...changed,
              ...('nodeIndex' in changed && {
                nodeIndex: allocation.nodeIndex + 1,
              }),
            }),
          ).rejects.toMatchObject({
            code: 'session-staged-coordinate-conflict',
          });
          expect(await read()).toEqual(before);
        });
      }),
  );

  it('requires a complete allocation and a valid assigned id', () => {
    const command = { ...input, sessionIndex: 1, nodeId: 'node_shared' };
    const valid = Schema.is(schema);
    const allocated = { ...command, nodeIndex: 1, pushIndex: 1 };
    expect(valid(command)).toBe(false);
    expect(valid({ ...allocated, id: 'wrong' })).toBe(false);
    expect(valid({ ...allocated, id: assignedA })).toBe(true);
  });

  // Only the first command exists. A second claim either repeats its key or lacks an original.
  const refusals = [
    {
      name: 'duplicate Session coordinates',
      sessionIndex: 1,
      code: 'node-snapshot-pending-ids-invalid',
    },
    {
      name: 'a missing acknowledged original',
      sessionIndex: 2,
      code: 'session-snapshot-acknowledged-command-missing',
    },
  ];

  it.effect.each(refusals)('snapshot refuses $name', ({ sessionIndex, code }) =>
    Effect.gen(function* () {
      const { node, read } = yield* open();
      const command = { ...input, sessionIndex: 1 };
      yield* Effect.promise(async () => {
        const allocation = await node.accept(command);
        const before = await read();
        const pendingCommands = [
          command,
          { ...command, ...allocation, sessionIndex },
        ];
        await expect(node.snapshot({ pendingCommands })).rejects.toMatchObject({
          code,
        });
        expect(await read()).toEqual(before);
      });
    }),
  );

  /*
   * 1. Fail projection after committing the foreign final.
   * 2. Reopen and replay B while its admission is still outstanding.
   */
  it.effect(
    'rebuilds after a foreign final commits but replay of B fails',
    () =>
      Effect.gen(function* () {
        const { node, attachment, projection, create, read } = yield* open();
        const a = { ...input, sessionIndex: 1 };
        const b = { ...input, sessionIndex: 2 };
        const { retainedB, committed } = yield* Effect.promise(async () => {
          await node.snapshot();
          const replica: IRecoveryNode = node;
          await replica.accept(a);
          if (node instanceof AggregateNode) {
            assert(attachment);
            const retained = await node.snapshot({
              pendingCommands: [{ ...aggregateInput, sessionIndex: 1 }],
            });
            await node.receiveRange(attachment, {
              range: {
                from: { aggregateIndex: 0, dispositionChainHash: genesisHash },
                through: firstAggregateCheckpoint,
                delta: rejectedA.delta,
              },
              view: aggregateCheckpointView(
                fixtureView,
                firstAggregateCheckpoint,
              ),
              resolutions: [
                rejectedAggregatePush(
                  { ...aggregateInput, sessionIndex: 1 },
                  retained.metadata.nodeId,
                ),
              ],
            });
          } else {
            assert(
              node instanceof LegacyServiceNode && setup.name === 'ServiceNode',
            );
            await node.receiveCommand(setup.rejected);
          }
          const retainedB = await replica.accept(b);
          expect(retainedB.nodeIndex).toBe(attachment ? 4 : 3);
          // 1 — Only the optimistic view fails. The durable counter must advance.
          failProjectedIncrement(projection);
          if (node instanceof AggregateNode) {
            assert(attachment);
            const through = {
              aggregateIndex: 2,
              dispositionChainHash: foreignFinal.dispositionChainHash,
            };
            await node.receiveRange(attachment, {
              range: {
                from: firstAggregateCheckpoint,
                through,
                delta: foreignFinal.delta,
              },
              view: aggregateCheckpointView(fixtureView, through),
              resolutions: [],
            });
          } else {
            assert(
              node instanceof LegacyServiceNode && setup.name === 'ServiceNode',
            );
            await node.receiveCommand(setup.foreign);
          }
          await expect(
            replica.snapshot({ pendingCommands: [b] }),
          ).rejects.toMatchObject({
            code: 'node-optimistic-view-failed',
          });
          expect(node.status()).toMatchObject({
            localAvailability: 'failed',
            blockedWork: true,
          });
          const committed = await read();
          expect(committed.commands).toMatchObject(
            attachment
              ? [
                  {
                    id: assignedA,
                    nodeIndex: 2,
                    pushIndex: 1,
                    aggregateIndex: 1,
                  },
                  {
                    id: null,
                    nodeIndex: 4,
                    pushIndex: 2,
                    aggregateIndex: null,
                  },
                ]
              : [
                  { id: assignedA, nodeIndex: 1, pushIndex: 1, [index]: null },
                  { id: assignedA, nodeIndex: 2, pushIndex: null, [index]: 1 },
                  { id: null, nodeIndex: 3, pushIndex: 2, [index]: null },
                  {
                    id: 'cmd_foreign',
                    nodeIndex: 4,
                    pushIndex: null,
                    [index]: 2,
                  },
                ],
          );
          expect(committed.resources).toMatchObject([
            { id: 'cnt_shared', amount: 1 },
          ]);
          expect(committed.metadata).toMatchObject([
            {
              [index]: 2,
              dispositionChainHash: '2'.repeat(64),
              admittedThroughPushIndex: 1,
            },
          ]);
          await node.close();
          return { retainedB, committed };
        });

        // 2 — The rebuilt view includes B once and leaves the journal intact.
        const { node: reopened } = yield* create();
        yield* Effect.promise(async () => {
          const replica: IRecoveryNode = reopened;
          if (reopened instanceof AggregateNode) {
            expect(await reopened.initializePagedStorage(false)).toMatchObject({
              created: false,
              needsSnapshot: false,
            });
            await reopened.authenticated(reopened.definition.identity);
          } else {
            assert(reopened instanceof LegacyServiceNode);
            expect(await reopened.initializeConnectedStorage(false)).toEqual({
              created: false,
            });
          }
          const rebuilt = await replica.snapshot({
            pendingCommands: [{ ...b, ...retainedB }],
          });
          expect(rebuilt).toMatchObject({
            nodeIndex: retainedB.nodeIndex + 1,
            pushIndex: 2,
            outcomeIndex: 1,
            metadata: { [index]: 2, admittedThroughPushIndex: 1 },
            resources: [{ id: 'cnt_shared', amount: 2 }],
            state: { localAvailability: 'available', blockedWork: false },
          });
          expect(rebuilt.commandCoverage).toEqual([
            {
              sessionId,
              sessionIndex: 2,
              pushIndex: 2,
              commandName: 'increment',
              nodeId: retainedB.nodeId,
              nodeIndex: retainedB.nodeIndex,
              resolution: null,
            },
          ]);
          expect(await read()).toEqual(committed);
          // Admission advances before B has an outcome.
          await reopened.admitted({
            admission: { _tag: 'Admitted', id: assignedB },
            pushIndex: 2,
          });
          expect(await reopened.snapshot()).toMatchObject({
            metadata: { admittedThroughPushIndex: 2 },
            outcomeIndex: 1,
            resources: [{ amount: 2 }],
          });
          expect(
            (await reopened.snapshot({ authoritative: true })).resources,
          ).toMatchObject([{ amount: 1 }]);
        });
      }),
  );

  it.effect(
    'retries originals and selected finals after append exhaustion with push positions left',
    () =>
      Effect.gen(function* () {
        const { node, attachment, read } = yield* open();
        const a = { ...input, sessionIndex: 1 };
        const b = { ...input, sessionIndex: 2 };

        const last = { ...input, sessionIndex: 3 };
        yield* Effect.promise(async () => {
          const replica: IRecoveryNode = node;
          const allocation = await replica.accept(a);
          if (node instanceof AggregateNode) {
            assert(attachment);
            await node.receiveRange(attachment, {
              range: {
                from: { aggregateIndex: 0, dispositionChainHash: genesisHash },
                through: firstAggregateCheckpoint,
                delta: rejectedA.delta,
              },
              view: aggregateCheckpointView(
                fixtureView,
                firstAggregateCheckpoint,
              ),
              resolutions: [
                rejectedAggregatePush(
                  { ...aggregateInput, sessionIndex: 1 },
                  allocation.nodeId,
                ),
              ],
            });
          } else {
            assert(
              node instanceof LegacyServiceNode && setup.name === 'ServiceNode',
            );
            await node.receiveCommand(setup.rejected);
          }
          await replica.accept(b);
          const current = {
            aggregateIndex: 2,
            dispositionChainHash: foreignFinal.dispositionChainHash,
          };
          const patch = {
            range: {
              from: firstAggregateCheckpoint,
              through: current,
              delta: foreignFinal.delta,
            },
            view: aggregateCheckpointView(fixtureView, current),
            resolutions: [],
          };
          if (node instanceof AggregateNode) {
            assert(attachment);
            await node.receiveRange(attachment, patch);
          } else {
            assert(
              node instanceof LegacyServiceNode && setup.name === 'ServiceNode',
            );
            await node.receiveCommand(setup.foreign);
          }
          await node.admitted({
            admission: { _tag: 'Admitted', id: assignedB },
            pushIndex: 2,
          });
          // Sparse history stands in for a retained prefix with many selected finals.
          await node.db
            .update(commands)
            .set({ nodeIndex: lastIndex - 1 })
            .where(eq(commands.sessionIndex, b.sessionIndex));
          const accepted = await replica.accept(last);
          expect(accepted).toEqual({
            sessionId,
            sessionIndex: 3,
            pushIndex: 3,
            nodeId: allocation.nodeId,
            nodeIndex: lastIndex,
          });
          const before = await read();
          expect(before.commands.at(-1)).toMatchObject({
            sessionIndex: 3,
            nodeIndex: lastIndex,
            pushIndex: 3,
          });
          await expect(
            replica.accept({ ...last, sessionIndex: 4 }),
          ).rejects.toMatchObject({ code: 'node-index-invalid' });
          expect(await read()).toEqual(before);
          expect(await replica.accept(last)).toEqual(accepted);
          expect(await replica.accept(a)).toEqual(allocation);
          let final: Promise<void>;
          if (node instanceof AggregateNode) {
            assert(attachment);
            await node.receiveRange(attachment, patch);
            const through = {
              aggregateIndex: 3,
              dispositionChainHash: '3'.repeat(64),
            };
            final = node.receiveRange(attachment, {
              range: {
                from: current,
                through,
                delta: {
                  upserted: [{ ...foreignResource, amount: 999 }],
                  deleted: [],
                },
              },
              view: aggregateCheckpointView(fixtureView, through),
              resolutions: [],
            });
          } else {
            assert(
              node instanceof LegacyServiceNode && setup.name === 'ServiceNode',
            );
            await node.receiveCommand(setup.foreign);
            final = node.receiveCommand({
              ...setup.foreign,
              id: 'cmd_exhausted_final',
              ...setup.next,
              dispositionChainHash: '3'.repeat(64),
              delta: {
                upserted: [{ ...foreignResource, amount: 999 }],
                deleted: [],
              },
            });
          }
          await expect(final).rejects.toMatchObject({
            code: 'node-index-invalid',
          });
          expect(node.status().blockedWork).toBe(true);
          expect(await read()).toEqual(before);
        });
      }),
  );

  it.effect(
    'retains the last producer allocation and retries it at the shared limit',
    () =>
      Effect.gen(function* () {
        const openProducer: () => Effect.Effect<
          Pick<IStorage, 'node' | 'read'>,
          unknown,
          Scope.Scope
        > = setup.openProducer;
        const { node, read } = yield* openProducer();
        const first = { ...input, sessionIndex: 1 };
        const last = { ...input, sessionIndex: 2 };
        yield* Effect.promise(async () => {
          const allocation = await node.accept(first);
          // Without selected finals both positions can reach the same bound.
          const previous = {
            nodeIndex: lastIndex - 1,
            pushIndex: lastIndex - 1,
          };
          await node.db.update(commands).set(previous);
          const accepted = await node.accept(last);
          expect(accepted).toEqual({
            sessionId,
            sessionIndex: 2,
            pushIndex: lastIndex,
            nodeId: allocation.nodeId,
            nodeIndex: lastIndex,
          });
          const before = await read();
          expect(before.commands).toMatchObject([
            { ...previous, [index]: null },
            { nodeIndex: lastIndex, pushIndex: lastIndex, [index]: null },
          ]);
          await expect(
            node.accept({ ...last, sessionIndex: 3 }),
          ).rejects.toMatchObject({ code: 'node-index-invalid' });
          expect(await node.accept(last)).toEqual(accepted);
          expect(await node.accept(first)).toEqual({
            ...allocation,
            ...previous,
          });
          expect(await read()).toEqual(before);
        });
      }),
  );
});

const invalidAllocation = {
  field: 'a future allocation',
  changed: { nodeIndex: 2 },
  code: 'session-staged-coordinate-conflict',
};
const resolution = { id: assignedA, commandName: 'increment', failure: null };
const capturedA = {
  nodeIndex: 1,
  pushIndex: 1,
  resources: [{ id: 'cnt_shared', amount: 1 }],
};
const resolvedA = {
  nodeIndex: 2,
  pushIndex: 1,
  outcomeIndex: 1,
  metadata: { admittedThroughPushIndex: 1 },
  resources: [{ id: 'cnt_shared', amount: 0 }],
};

describe('Aggregate Session view installation', () => {
  const { identity, metadata } = counterSnapshot;
  for (const [field, changed, checkpoint] of [
    ...aggregateMismatches.map(
      ({ field, changed }) => [field, changed] as const,
    ),
    ['systemName', { systemName: 'another' }],
    [
      'claims.aggregateId',
      {
        claims: {
          aggregateId: 'another',
          identity: { userId: 'member' },
          projection: {},
          identityBindings: {},
        },
      },
    ],
    ['metadata.aggregateId', {}, { aggregateId: 'another' }],
    ['aggregateIndex', {}, { aggregateIndex: null }],
    ['dispositionChainHash', {}, { dispositionChainHash: null }],
  ] as const) {
    it.effect(`rejects invalid ${field} on first installation`, () =>
      Effect.gen(function* () {
        const db = yield* openReplica(
          models,
          aggregateSessionRepoDbConfig.tables,
        );
        const before = readAggregateReplica(db);
        const delivery = {
          ...counterSnapshot,
          identity: { ...identity, ...changed },
          metadata: { ...metadata, ...checkpoint },
        };
        const refused = yield* installAggregateNodeView({
          db,
          definition: aggregateDefinition,
          sessionId,
          delivery,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'session-snapshot-identity-conflict' },
        });
        expect(readAggregateReplica(db)).toEqual(before);
      }),
    );
  }

  it.effect.each([
    invalidAllocation,
    {
      field: 'a resolution ahead of the checkpoint',
      changed: { resolution: { ...resolution, aggregateIndex: 1 } },
      code: 'session-snapshot-receipt-invalid',
    },
  ])('rejects $field before learning its coordinates', ({ changed, code }) =>
    Effect.gen(function* () {
      const { replica, initialized } = yield* openAggregateOrigin();
      yield* stageAggregateSessionCommandTx(replica.db, {
        initialized,
        contractName: 'increment',
        contract: aggregateIncrement,
        payload: {},
      });
      const before = readAggregateReplica(replica.db);
      const commandCoverage = [{ ...firstAllocation, ...changed }];
      const delivery = {
        ...counterSnapshot,
        nodeIndex: 1,
        pushIndex: 1,
        commandCoverage,
      };
      const refused = yield* installAggregateNodeView({
        ...replica,
        delivery,
      }).pipe(Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({ value: { code } });
      expect(readAggregateReplica(replica.db)).toEqual(before);
    }).pipe(withIds),
  );
  it.effect('rejects a different local Session on reattachment', () =>
    Effect.gen(function* () {
      const { replica } = yield* openAggregateOrigin();
      const before = readAggregateReplica(replica.db);
      const refused = yield* installAggregateNodeView({
        ...replica,
        sessionId: 'sesn_another',
        delivery: counterSnapshot,
      }).pipe(Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({
        _tag: 'Some',
        value: { code: 'session-snapshot-identity-conflict' },
      });
      expect(readAggregateReplica(replica.db)).toEqual(before);
    }),
  );

  /*
   * 1. Lose A’s reply and capture the origin and observer snapshots.
   * 2. Stage B, interrupt its replay and retry the same installation.
   * 3. Resolve A while B is still local.
   */
  it.effect(
    'retries a lost reply and rolls back a failed replay before installing A',
    () =>
      Effect.gen(function* () {
        const { node, attachment, read } = yield* openAggregate();
        const initial = yield* Effect.promise(() => node.snapshot());
        const { replica, initialized } = yield* openAggregateOrigin(initial);
        const { db, definition } = replica;
        const increment = {
          initialized,
          contractName: 'increment',
          contract: aggregateIncrement,
          payload: {},
        };
        let command!: IAggregateNodeCommand;
        yield* stageAggregateSessionCommandTx(db, {
          ...increment,
          onCommandStaged: input => {
            command = input;
          },
        });
        const staged = readAggregateReplica(db);
        expect(staged.commands).toMatchObject([
          { ...unallocated, aggregateIndex: null },
        ]);
        // 1 — Only the origin asks for A’s allocation.
        const lost = yield* Effect.promise(() => node.accept(command));
        expect(readAggregateReplica(db)).toEqual(staged);
        const captured = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: [command] }),
        );
        const { nodeId } = lost;
        expect(captured).toMatchObject({
          ...capturedA,
          nodeIndex: lost.nodeIndex,
        });
        expect(captured.commandCoverage).toEqual([
          { ...firstAllocation, ...lost },
        ]);

        const observer = yield* openReplica(
          models,
          aggregateSessionRepoDbConfig.tables,
        );
        const observed = yield* Effect.promise(() => node.snapshot());
        expect(observed.commandCoverage).toEqual([]);
        const publicView = { ...snapshot, ...observed };
        yield* installAggregateNodeView({
          definition,
          db: observer,
          sessionId: 'sesn_observer',
          delivery: publicView,
        });
        expect(readAggregateReplica(observer)).toMatchObject({
          commands: [],
          resources: [{ amount: 1 }],
        });

        // 2 — B is staged while the snapshot covering A is in flight.
        yield* stageAggregateSessionCommandTx(db, increment);
        const before = readAggregateReplica(db);
        const [a, b] = before.commands;
        expect(before.resources).toMatchObject([{ amount: 2 }]);
        expect(yield* Effect.promise(() => node.accept(command))).toEqual(lost);
        expect((yield* Effect.promise(read)).commands).toHaveLength(1);

        const reads = yield* trackCounterReads(db);
        const failure = new Error('Replay failed after writing B');
        const apply = operationApplication.applyOperationTx;
        const fault = vi
          .spyOn(operationApplication, 'applyOperationTx')
          .mockImplementation(input =>
            Effect.gen(function* () {
              expect(readAggregateReplica(db).resources).toMatchObject([
                { amount: 1 },
              ]);
              yield* apply(input);
              const written = readAggregateReplica(db);
              expect(written.resources).toMatchObject([{ amount: 2 }]);
              expect(written.commands[0]).toMatchObject({
                nodeId,
                nodeIndex: lost.nodeIndex,
                inverseOperations: null,
              });
              expect(written.metadata).toMatchObject([
                { afterNodeIndex: lost.nodeIndex },
              ]);
              return yield* Effect.die(failure);
            }),
          );
        const delivery = { ...snapshot, ...captured };
        const rolledBack = yield* installAggregateNodeView({
          ...replica,
          delivery,
        }).pipe(
          Effect.exit,
          Effect.ensuring(Effect.sync(() => fault.mockRestore())),
        );
        if (Exit.isSuccess(rolledBack)) {
          throw new Error('Expected replay failure');
        }
        expect(Cause.squash(rolledBack.cause)).toBe(failure);
        expect(readAggregateReplica(db)).toEqual(before);
        expect(reads).toEqual(noReads);

        const installed = yield* installAggregateNodeView({
          ...replica,
          delivery,
        });
        const covered = readAggregateReplica(db);
        const coveredA = {
          ...a,
          nodeId,
          nodeIndex: lost.nodeIndex,
          pushIndex: 1,
          inverseOperations: null,
        };
        expect(covered.commands).toEqual([coveredA, b]);
        expect(covered.commands[1]?.inverseOperations).not.toBeNull();
        expect(covered.resources).toMatchObject([{ amount: 2 }]);
        expect(reads).toEqual(noReads);

        // A snapshot for observers cannot account for the originating Session's covered input.
        const refused = yield* installAggregateNodeView({
          ...replica,
          delivery: publicView,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'session-snapshot-pending-partition-invalid' },
        });
        expect(readAggregateReplica(db)).toEqual(covered);

        // 3 — Rejecting A restores zero only until the uncovered B replays.
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: {
              from: { aggregateIndex: 0, dispositionChainHash: genesisHash },
              through: firstAggregateCheckpoint,
              delta: rejectedA.delta,
            },
            view: aggregateCheckpointView(
              fixtureView,
              firstAggregateCheckpoint,
            ),
            resolutions: [rejectedAggregatePush(command, nodeId)],
          }),
        );
        const pendingCommands = [{ ...command, ...lost, id: null }];
        const final = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands }),
        );
        expect(final).toMatchObject({
          ...resolvedA,
          nodeIndex: lost.nodeIndex + 1,
        });
        expect(final.commandCoverage[0]?.resolution).toEqual({
          ...resolution,
          aggregateIndex: 1,
          failure: rejectedIncrement,
        });
        yield* installAggregateNodeView({
          ...replica,
          installed,
          delivery: { ...snapshot, ...final },
        });
        expect(reads).toEqual({ 0: [], 1: ['cnt_shared'], 2: [undefined] });
        const settled = readAggregateReplica(db);
        expect(settled.commands).toHaveLength(2);
        expect(settled.commands[0]).toEqual({
          ...coveredA,
          aggregateIndex: 1,
          failure: JSON.stringify(rejectedIncrement),
        });
        expect(settled.commands[1]).toMatchObject({
          sessionIndex: 2,
          stagingOutcome: b!.stagingOutcome,
          aggregateIndex: null,
        });
        expect(settled.resources).toMatchObject([{ amount: 1 }]);
        expect((yield* Effect.promise(read)).commands).toHaveLength(1);
      }).pipe(withIds),
  );
  /*
   * 1. Move the local checkpoint beyond a snapshot covering A and B.
   * 2. Authorize replacement, discard B and stage the next edit.
   */
  it.effect(
    'requires explicit checkpoint replacement and never reuses discarded Session positions',
    () =>
      Effect.gen(function* () {
        const { node, attachment } = yield* openAggregate();
        const initial = yield* Effect.promise(() => node.snapshot());
        const { replica, initialized } = yield* openAggregateOrigin(initial);
        const { db } = replica;
        const staged: IAggregateNodeCommand[] = [];
        const increment = {
          initialized,
          contractName: 'increment',
          contract: aggregateIncrement,
          payload: {},
        };
        const capturedIncrement = {
          ...increment,
          onCommandStaged: (command: IAggregateNodeCommand) =>
            staged.push(command),
        };
        yield* stageAggregateSessionCommandTx(db, capturedIncrement);
        yield* stageAggregateSessionCommandTx(db, capturedIncrement);
        const a = staged[0]!;
        const b = staged[1]!;
        const originalB = readAggregateReplica(db).commands[1];
        yield* Effect.promise(() => node.accept(a));
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: {
              from: { aggregateIndex: 0, dispositionChainHash: genesisHash },
              through: firstAggregateCheckpoint,
              delta: rejectedA.delta,
            },
            view: aggregateCheckpointView(
              fixtureView,
              firstAggregateCheckpoint,
            ),
            resolutions: [rejectedAggregatePush(a, attachment.nodeId)],
          }),
        );
        const retainedB = yield* Effect.promise(() => node.accept(b));
        yield* Effect.promise(() =>
          node.admitted({
            admission: { _tag: 'Admitted', id: assignedB },
            pushIndex: 2,
          }),
        );
        const captured = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: [a, b] }),
        );
        const delivery = { ...snapshot, ...captured };
        yield* installAggregateNodeView({ ...replica, delivery });
        // 1 — Reinstalling an older snapshot must leave both commands intact.
        db.update(aggregateSessionRepoDbConfig.schema.sessionMetadata)
          .set({
            afterNodeIndex: captured.nodeIndex + 1,
            aggregateIndex: captured.metadata.aggregateIndex! + 1,
          })
          .run();
        const before = readAggregateReplica(db);
        expect(before.commands[0]).toMatchObject({ aggregateIndex: 1 });
        const refused = yield* installAggregateNodeView({
          ...replica,
          delivery,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'session-snapshot-checkpoint-conflict' },
        });
        expect(readAggregateReplica(db)).toEqual(before);
        // 2 — Discarding pending work cannot reset the Session sequence.
        const repaired = yield* installAggregateNodeView({
          ...replica,
          delivery,
          replaceCheckpoint: true,
        });
        expect(repaired).toMatchObject({
          lastSessionIndex: 2,
          afterNodeIndex: captured.nodeIndex,
        });
        expect(readAggregateReplica(db).commands).toEqual([
          {
            ...originalB,
            nodeId: retainedB.nodeId,
            nodeIndex: retainedB.nodeIndex,
            pushIndex: retainedB.pushIndex,
            inverseOperations: null,
          },
        ]);
        const current = yield* Effect.promise(() => node.snapshot());
        yield* installAggregateNodeView({
          ...replica,
          delivery: { ...snapshot, ...current },
          discardPending: true,
        });
        expect(readAggregateReplica(db).commands).toEqual([]);
        const next = yield* stageAggregateSessionCommandTx(db, increment);
        expect(next.sessionIndex).toBe(3);
        expect(next).not.toHaveProperty('id');
      }).pipe(withIds),
  );
});

describe('AggregateNode read tables', () => {
  it.effect(
    'installs an empty live range once and resolves a missing private failure through an attached Session',
    () =>
      Effect.gen(function* () {
        const { node: previous, create } = yield* openAggregate();
        yield* Effect.promise(() => previous.close());
        const { node } = yield* create();
        const from = { aggregateIndex: 100, dispositionChainHash: genesisHash };
        const through = {
          aggregateIndex: 150,
          dispositionChainHash: finalHash,
        };
        const { nodeId } = yield* Effect.promise(() =>
          node.initializePagedStorage(false),
        );
        const attachment = {
          ...node.definition,
          nodeId,
          assertCurrent: vi.fn(),
          async readResourceChanges() {
            return {
              cursor: null,
              checkpoint: from,
              view: aggregateCheckpointView('a'.repeat(64), from),
              rows: [
                {
                  modelName: 'counter',
                  resourceId: baselineResource.id,
                  lastIndex: 100,
                  deleted: false as const,
                  resource: JSON.stringify(baselineResource),
                },
              ],
            };
          },
          async readPushResolutions() {
            return { through: 100, hasMore: false, resolutions: [] };
          },
        };
        yield* Effect.promise(() => node.authenticated(attachment.identity));
        yield* Effect.promise(() => node.reconcile(attachment));
        const first = { ...aggregateInput, sessionIndex: 1 };
        const retained = yield* Effect.promise(() => node.accept(first));
        const deliveries: IAggregateNodeDelivery[] = [];
        const lease = yield* Effect.promise(() =>
          node.subscribe({
            sessionId: 'sesn_observer',
            requests: () => [],
            async view(delivery) {
              deliveries.push(delivery);
            },
          }),
        );
        const db = yield* openReplica(
          models,
          aggregateSessionRepoDbConfig.tables,
        );
        const replica = {
          db,
          sessionId: 'sesn_observer' as const,
          definition: aggregateDefinition,
        };
        const installed = yield* installAggregateNodeView({
          ...replica,
          delivery: deliveries[0]!,
        });
        if (installed === 'gap') throw new Error('Missing initial snapshot');
        const patch = {
          range: { from, through, delta: { upserted: [], deleted: [] } },
          view: aggregateCheckpointView('a'.repeat(64), through),
          resolutions: [],
        };
        yield* Effect.promise(() => node.receiveRange(attachment, patch));
        expect(deliveries[1]).toMatchObject({
          _tag: 'Delta',
          metadata: through,
          commandCoverage: [],
          outcomeIndex: 0,
        });
        const advanced = yield* installAggregateNodeView({
          ...replica,
          installed,
          delivery: deliveries[1]!,
        });
        expect(advanced).toMatchObject({
          aggregateIndex: 150,
          afterNodeIndex: installed.afterNodeIndex + 1,
        });
        if (advanced === 'gap') throw new Error('Unexpected reset');
        const {
          claims,
          stagingOutcome: _staged,
          nodeIndex: _index,
          ...original
        } = { ...first, ...retained };
        const proof = {
          ...original,
          id: assignedA,
          identity: Schema.decodeUnknownSync(Schema.JsonObject)(
            claims.identity,
          ),
          ...through,
          outcome: {
            _tag: 'Failure' as const,
            failure: rejectedIncrement,
            finalizedAt: new Date('2026-12-31T01:00:00.123Z'),
          },
        };
        const covered = { ...patch, resolutions: [proof] };
        yield* Effect.promise(async () => {
          await node.receiveRange(attachment, covered);
          await node.receiveRange(attachment, covered);
          expect(deliveries).toHaveLength(3);
          expect(
            await node.snapshot({ pendingCommands: [first] }),
          ).toMatchObject({
            metadata: through,
            outcomeIndex: 1,
            resources: [{ amount: 0 }],
            commandCoverage: [
              { resolution: { id: assignedA, failure: rejectedIncrement } },
            ],
          });
          expect(
            await node.db.values(
              sql`SELECT pushIndex,aggregateIndex,disposition,finalizedAt FROM commands`,
            ),
          ).toEqual([[1, 150, 'Failure', proof.outcome.finalizedAt.getTime()]]);
        });
        const final = yield* installAggregateNodeView({
          ...replica,
          installed: advanced,
          delivery: deliveries[2]!,
        });
        expect(final).toMatchObject({ aggregateIndex: 150, outcomeIndex: 1 });
        expect(readAggregateReplica(db).resources).toMatchObject([
          { amount: 0 },
        ]);
        lease.detach();
      }),
  );
  it.effect(
    'requires an authenticated snapshot if a new unique index rejects cached rows',
    () =>
      Effect.gen(function* () {
        const { node, definition, create, read, attachment } =
          yield* openAggregate();
        const command = { ...aggregateInput, sessionIndex: 1 };
        const retained = yield* Effect.promise(() => node.accept(command));
        const duplicate = { ...baselineResource, id: 'cnt_other' };
        const checkpoint = {
          aggregateIndex: 1,
          dispositionChainHash: '2'.repeat(64),
        };
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: {
              from: { aggregateIndex: 0, dispositionChainHash: genesisHash },
              through: checkpoint,
              delta: { upserted: [duplicate], deleted: [] },
            },
            view: aggregateCheckpointView(fixtureView, checkpoint),
            resolutions: [],
          }),
        );
        const before = yield* Effect.promise(read);
        yield* Effect.promise(() => node.close());
        const counter = makeModel({
          definition: defineModel({ name: 'counter', abbreviation: 'cnt' }),
          version: 1,
          attributes: { amount: primitives.integer() },
          indexes: [
            {
              name: 'unique_counter_amount',
              columns: ['amount'],
              unique: true,
            },
          ],
        });
        const { node: reopened } = yield* create({
          ...definition,
          models: { counter },
        });
        yield* Effect.promise(async () => {
          expect(await reopened.initializePagedStorage(false)).toMatchObject({
            needsSnapshot: true,
            nodeId: retained.nodeId,
          });
          await expect(reopened.snapshot()).rejects.toMatchObject({
            code: 'node-read-tables-snapshot-required',
          });
          expect(await read()).toEqual(before);
          await reopened.authenticated(reopened.definition.identity);
          const allowed = {
            ...attachment,
            async readResourceChanges() {
              return {
                checkpoint,
                view: aggregateCheckpointView(fixtureView, checkpoint),
                cursor: null,
                rows: [
                  {
                    modelName: baselineResource.modelName,
                    resourceId: baselineResource.id,
                    lastIndex: 1,
                    deleted: false as const,
                    resource: JSON.stringify(baselineResource),
                  },
                ],
              };
            },
            async readPushResolutions() {
              return { through: 1, hasMore: false, resolutions: [] };
            },
          };
          await reopened.reconcile(allowed);
          expect(await reopened.accept(command)).toEqual(retained);
          expect((await read()).commands).toEqual(before.commands);
          expect((await reopened.snapshot()).resources).toMatchObject([
            { id: baselineResource.id, amount: 1 },
          ]);
        });
      }),
  );

  it.effect(
    'does not recreate the read table while the retained execution hash is invalid',
    () =>
      Effect.gen(function* () {
        const { node, create, attachment, read } = yield* openAggregate();
        const { db } = node;
        const command = { ...aggregateInput, sessionIndex: 1 };
        const retained = yield* Effect.promise(() => node.accept(command));
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: {
              from: { aggregateIndex: 0, dispositionChainHash: genesisHash },
              through: firstAggregateCheckpoint,
              delta: foreignFinal.delta,
            },
            view: aggregateCheckpointView(
              fixtureView,
              firstAggregateCheckpoint,
            ),
            resolutions: [rejectedAggregatePush(command, retained.nodeId)],
          }),
        );
        const before = yield* Effect.promise(read);
        yield* Effect.promise(() => node.close());
        const { node: reopened } = yield* create();
        yield* Effect.promise(async () => {
          await db.run(sql`DROP TABLE counter`);
          await db.run(
            sql`UPDATE commands SET dispositionChainHash = 'mismatch' WHERE aggregateIndex = 1`,
          );
          await expect(
            reopened.initializePagedStorage(false),
          ).rejects.toMatchObject({
            code: 'node-storage-upgrade-invalid',
          });
          expect(
            await db.values(
              sql`SELECT name FROM sqlite_master WHERE name = 'counter'`,
            ),
          ).toEqual([]);
          await db.run(
            sql`UPDATE commands SET dispositionChainHash = ${finalHash} WHERE aggregateIndex = 1`,
          );
          expect(await reopened.initializePagedStorage(false)).toMatchObject({
            needsSnapshot: true,
            nodeId: retained.nodeId,
          });
          await reopened.authenticated(reopened.definition.identity);
          await reopened.reconcile({
            ...attachment,
            async readResourceChanges() {
              return {
                checkpoint: firstAggregateCheckpoint,
                view: aggregateCheckpointView(
                  fixtureView,
                  firstAggregateCheckpoint,
                ),
                cursor: null,
                rows: [
                  {
                    modelName: foreignResource.modelName,
                    resourceId: foreignResource.id,
                    lastIndex: 1,
                    deleted: false as const,
                    resource: JSON.stringify(foreignResource),
                  },
                ],
              };
            },
            async readPushResolutions({ afterPushIndex }) {
              expect(afterPushIndex).toBe(1);
              return { through: 1, hasMore: false, resolutions: [] };
            },
          });
          expect(await read()).toEqual(before);
          expect((await reopened.snapshot()).resources).toMatchObject([
            { amount: 1 },
          ]);
        });
      }),
  );

  it.effect(
    'recovers a lost push reply without repeating its prediction after repeated resource repair',
    () =>
      Effect.gen(function* () {
        const { node, create, read, attachment } = yield* openAggregate();
        const command = { ...aggregateInput, sessionIndex: 1 };
        const retained = yield* Effect.promise(() => node.accept(command));
        yield* Effect.promise(() => node.close());
        const { node: reopened } = yield* create();
        yield* Effect.promise(async () => {
          const stored = {
            ...baselineResource,
            amount: 1,
          };
          const {
            claims,
            nodeIndex: _nodeIndex,
            stagingOutcome: _staging,
            ...original
          } = command;
          const outcome = {
            _tag: 'Success' as const,
            success: 1,
            finalizedAt: new Date(5),
          };
          const recovery = {
            ...attachment,
            async readResourceChanges() {
              return {
                checkpoint: firstAggregateCheckpoint,
                view: aggregateCheckpointView(
                  fixtureView,
                  firstAggregateCheckpoint,
                ),
                cursor: null,
                rows: [
                  {
                    modelName: stored.modelName,
                    resourceId: stored.id,
                    lastIndex: 1,
                    deleted: false as const,
                    resource: JSON.stringify(stored),
                  },
                ],
              };
            },
            async readPushResolutions({
              afterPushIndex,
            }: {
              afterPushIndex: number;
            }) {
              return {
                through: 1,
                hasMore: false,
                resolutions:
                  afterPushIndex === 0
                    ? [
                        {
                          ...original,
                          ...firstAggregateCheckpoint,
                          id: assignedA,
                          nodeId: retained.nodeId,
                          pushIndex: 1,
                          identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                            claims.identity,
                          ),
                          outcome,
                        },
                      ]
                    : [],
              };
            },
          };
          await reopened.db.run(sql`DROP TABLE counter`);
          expect(await reopened.initializePagedStorage(false)).toMatchObject({
            needsSnapshot: true,
            nodeId: retained.nodeId,
          });
          await reopened.authenticated(reopened.definition.identity);
          await reopened.reconcile(recovery);
          const installed = await reopened.snapshot();
          expect(installed).toMatchObject({
            pushIndex: 1,
            outcomeIndex: 1,
            metadata: { nodeId: retained.nodeId, admittedThroughPushIndex: 1 },
            resources: [{ id: 'cnt_shared', amount: 1 }],
          });
          const before = await read();
          await reopened.db.run(sql`DROP TABLE counter`);
          await reopened.requireFreshConfirmedView(() => true);
          await reopened.reconcile(recovery);
          expect(await reopened.snapshot()).toMatchObject({
            metadata: installed.metadata,
            outcomeIndex: 1,
            resources: installed.resources,
          });
          expect(await reopened.accept(command)).toEqual(retained);
          expect(await read()).toEqual(before);
          expect(await reopened.readSubmissions({ limit: 1 })).toMatchObject([
            { pushIndex: 1, outcome },
          ]);
        });
      }),
  );
});

describe('Service Session view installation', () => {
  const { identity, metadata } = serviceSnapshot;
  for (const [field, changed, checkpoint] of [
    ...serviceMismatches.map(({ field, changed }) => [field, changed] as const),
    ['systemName', { systemName: 'another' }],
    ['serviceVersion', { serviceVersion: 2 }],
    ['serviceIndex', {}, { serviceIndex: null }],
    ['dispositionChainHash', {}, { dispositionChainHash: null }],
  ] as const) {
    it.effect(`rejects invalid ${field} on first installation`, () =>
      Effect.gen(function* () {
        const db = yield* openReplica(
          models,
          serviceSessionRepoDbConfig.tables,
        );
        const before = readServiceReplica(db);
        const delivery = {
          ...serviceSnapshot,
          identity: { ...identity, ...changed },
          metadata: { ...metadata, ...checkpoint },
        };
        const refused = yield* installServiceNodeView({
          db,
          definition: serviceDefinition,
          sessionId,
          delivery,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'session-snapshot-identity-conflict' },
        });
        expect(readServiceReplica(db)).toEqual(before);
      }),
    );
  }

  it.effect.each([
    invalidAllocation,
    {
      field: 'a resolution ahead of the checkpoint',
      changed: { resolution: { ...resolution, serviceIndex: 1 } },
      code: 'session-snapshot-receipt-invalid',
    },
  ])('rejects $field before learning its coordinates', ({ changed, code }) =>
    Effect.gen(function* () {
      const { replica, claims } = yield* openServiceOrigin();
      yield* stageServiceSessionCommandTx({
        ...replica,
        claims,
        contract: serviceIncrement,
        payload: {},
      });
      const before = readServiceReplica(replica.db);
      const commandCoverage = [{ ...firstAllocation, ...changed }];
      const delivery = {
        ...serviceSnapshot,
        nodeIndex: 1,
        pushIndex: 1,
        commandCoverage,
      };
      const refused = yield* installServiceNodeView({
        ...replica,
        delivery,
      }).pipe(Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({ value: { code } });
      expect(readServiceReplica(replica.db)).toEqual(before);
    }).pipe(withIds),
  );

  /*
   * 1. Lose A’s reply and capture the origin and observer snapshots.
   * 2. Stage B, interrupt its replay and retry the same installation.
   * 3. Resolve A while B is still local.
   */
  it.effect(
    'retries a lost reply and rolls back a failed replay before installing A',
    () =>
      Effect.gen(function* () {
        const { node, read } = yield* openService();
        const initial = yield* Effect.promise(() => node.snapshot());
        const { replica, claims } = yield* openServiceOrigin(initial);
        const { db, definition } = replica;
        const increment = {
          ...replica,
          claims,
          contract: serviceIncrement,
          payload: {},
        };
        const { command } = yield* stageServiceSessionCommandTx(increment);
        const staged = readServiceReplica(db);
        expect(staged.commands).toMatchObject([
          { ...unallocated, serviceIndex: null },
        ]);
        // 1 — Only the origin asks for A’s allocation.
        const lost = yield* Effect.promise(() => node.accept(command));
        expect(readServiceReplica(db)).toEqual(staged);
        const captured = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: [command] }),
        );
        const { nodeId } = lost;
        expect(captured).toMatchObject(capturedA);
        expect(captured.commandCoverage).toEqual([
          { ...firstAllocation, nodeId },
        ]);

        const observer = yield* openReplica(
          models,
          serviceSessionRepoDbConfig.tables,
        );
        const observed = yield* Effect.promise(() => node.snapshot());
        expect(observed.commandCoverage).toEqual([]);
        const publicView = { ...snapshot, ...observed };
        yield* installServiceNodeView({
          definition,
          db: observer,
          sessionId: 'sesn_observer',
          delivery: publicView,
        });
        expect(readServiceReplica(observer)).toMatchObject({
          commands: [],
          resources: [{ amount: 1 }],
        });

        // 2 — B is staged while the snapshot covering A is in flight.
        yield* stageServiceSessionCommandTx(increment);
        const before = readServiceReplica(db);
        const [a, b] = before.commands;
        expect(before.resources).toMatchObject([{ amount: 2 }]);
        expect(yield* Effect.promise(() => node.accept(command))).toEqual(lost);
        expect((yield* Effect.promise(read)).commands).toHaveLength(1);

        const reads = yield* trackCounterReads(db);
        const failure = new Error('Replay failed after writing B');
        const apply = operationApplication.applyOperationTx;
        const fault = vi
          .spyOn(operationApplication, 'applyOperationTx')
          .mockImplementation(input =>
            Effect.gen(function* () {
              expect(readServiceReplica(db).resources).toMatchObject([
                { amount: 1 },
              ]);
              yield* apply(input);
              const written = readServiceReplica(db);
              expect(written.resources).toMatchObject([{ amount: 2 }]);
              expect(written.commands[0]).toMatchObject({
                nodeId,
                nodeIndex: 1,
                inverseOperations: null,
              });
              expect(written.metadata).toMatchObject([{ afterNodeIndex: 1 }]);
              return yield* Effect.die(failure);
            }),
          );
        const delivery = { ...snapshot, ...captured };
        const rolledBack = yield* installServiceNodeView({
          ...replica,
          delivery,
        }).pipe(
          Effect.exit,
          Effect.ensuring(Effect.sync(() => fault.mockRestore())),
        );
        if (Exit.isSuccess(rolledBack)) {
          throw new Error('Expected replay failure');
        }
        expect(Cause.squash(rolledBack.cause)).toBe(failure);
        expect(readServiceReplica(db)).toEqual(before);
        expect(reads).toEqual(noReads);

        const installed = yield* installServiceNodeView({
          ...replica,
          delivery,
        });
        const covered = readServiceReplica(db);
        const coveredA = {
          ...a,
          nodeId,
          nodeIndex: 1,
          pushIndex: 1,
          inverseOperations: null,
        };
        expect(covered.commands).toEqual([coveredA, b]);
        expect(covered.commands[1]?.inverseOperations).not.toBeNull();
        expect(covered.resources).toMatchObject([{ amount: 2 }]);
        expect(reads).toEqual(noReads);

        // A snapshot for observers cannot account for the originating Session's covered input.
        const refused = yield* installServiceNodeView({
          ...replica,
          delivery: publicView,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'session-snapshot-pending-partition-invalid' },
        });
        expect(readServiceReplica(db)).toEqual(covered);

        // 3 — Rejecting A restores zero only until the uncovered B replays.
        yield* Effect.promise(() => node.receiveCommand(rejectedService));
        const pendingCommands = [{ ...command, ...lost, id: null }];
        const final = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands }),
        );
        expect(final).toMatchObject(resolvedA);
        expect(final.commandCoverage[0]?.resolution).toEqual({
          ...resolution,
          serviceIndex: 1,
          failure: rejectedIncrement,
        });
        yield* installServiceNodeView({
          ...replica,
          installed,
          delivery: { ...snapshot, ...final },
        });
        expect(reads).toEqual({ 0: [], 1: ['cnt_shared'], 2: [undefined] });
        const settled = readServiceReplica(db);
        expect(settled.commands).toHaveLength(2);
        expect(settled.commands[0]).toEqual({
          ...coveredA,
          serviceIndex: 1,
          failure: JSON.stringify(rejectedIncrement),
        });
        expect(settled.commands[1]).toMatchObject({
          sessionIndex: 2,
          stagingOutcome: b!.stagingOutcome,
          serviceIndex: null,
        });
        expect(settled.resources).toMatchObject([{ amount: 1 }]);
        expect((yield* Effect.promise(read)).commands).toHaveLength(2);
      }).pipe(withIds),
  );
  /*
   * 1. Move the local checkpoint beyond a snapshot covering A and B.
   * 2. Authorize replacement, discard B and stage the next edit.
   */
  it.effect(
    'requires explicit checkpoint replacement and never reuses discarded Session positions',
    () =>
      Effect.gen(function* () {
        const { node } = yield* openService();
        const initial = yield* Effect.promise(() => node.snapshot());
        const { replica, claims } = yield* openServiceOrigin(initial);
        const { db } = replica;
        const increment = {
          ...replica,
          claims,
          contract: serviceIncrement,
          payload: {},
        };
        const { command: a } = yield* stageServiceSessionCommandTx(increment);
        const { command: b } = yield* stageServiceSessionCommandTx(increment);
        const originalB = readServiceReplica(db).commands[1];
        yield* Effect.promise(() => node.accept(a));
        yield* Effect.promise(() => node.receiveCommand(rejectedService));
        const retainedB = yield* Effect.promise(() => node.accept(b));
        yield* Effect.promise(() =>
          node.admitted({
            admission: { _tag: 'Admitted', id: assignedB },
            pushIndex: 2,
          }),
        );
        const captured = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: [a, b] }),
        );
        const delivery = { ...snapshot, ...captured };
        yield* installServiceNodeView({ ...replica, delivery });
        // 1 — Reinstalling an older snapshot must leave both commands intact.
        db.update(serviceSessionRepoDbConfig.schema.serviceSessionMetadata)
          .set({
            afterNodeIndex: captured.nodeIndex + 1,
            serviceIndex: captured.metadata.serviceIndex! + 1,
          })
          .run();
        const before = readServiceReplica(db);
        expect(before.commands[0]).toMatchObject({ serviceIndex: 1 });
        const refused = yield* installServiceNodeView({
          ...replica,
          delivery,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'session-snapshot-checkpoint-conflict' },
        });
        expect(readServiceReplica(db)).toEqual(before);
        // 2 — Discarding pending work cannot reset the Session sequence.
        const repaired = yield* installServiceNodeView({
          ...replica,
          delivery,
          replaceCheckpoint: true,
        });
        expect(repaired).toMatchObject({
          lastSessionIndex: 2,
          afterNodeIndex: captured.nodeIndex,
        });
        expect(readServiceReplica(db).commands).toEqual([
          {
            ...originalB,
            nodeId: retainedB.nodeId,
            nodeIndex: retainedB.nodeIndex,
            pushIndex: retainedB.pushIndex,
            inverseOperations: null,
          },
        ]);
        const current = yield* Effect.promise(() => node.snapshot());
        yield* installServiceNodeView({
          ...replica,
          delivery: { ...snapshot, ...current },
          discardPending: true,
        });
        expect(readServiceReplica(db).commands).toEqual([]);
        const { command } = yield* stageServiceSessionCommandTx(increment);
        expect(command).toMatchObject({
          sessionIndex: 3,
          id: null,
          nodeId: null,
          nodeIndex: null,
          pushIndex: null,
        });
      }).pipe(withIds),
  );
});

describe('ServiceNode read tables', () => {
  it.effect(
    'recomputes rows with matching DDL when materializer declarations changed',
    () =>
      Effect.gen(function* () {
        const { node, create, read } = yield* openService();
        const command = { ...serviceInput, sessionIndex: 1 };
        const retained = yield* Effect.promise(() => node.accept(command));
        yield* Effect.promise(() =>
          node.receiveCommand({ ...foreignFinal, serviceIndex: 1 }),
        );
        const before = yield* Effect.promise(read);
        yield* Effect.promise(() => node.close());
        const { node: reopened } = yield* create();
        yield* Effect.promise(async () => {
          await reopened.db.run(sql`UPDATE counter SET amount = 90`);
          await reopened.db.run(
            sql`UPDATE nodeReadTableBaseline SET declarations = '{}'`,
          );
          expect(await reopened.initializeConnectedStorage(false)).toEqual({
            created: false,
          });
          expect(await read()).toEqual(before);
          expect(await reopened.accept(command)).toEqual(retained);
          expect((await reopened.snapshot()).resources).toMatchObject([
            { amount: 2 },
          ]);
        });
      }),
  );
});

describe('Session composition', () => {
  const sharedWorkerUrl = 'https://zerospin.test/session.js';

  it.effect(
    'cancels unfinished connection acquisition through its owning Scope',
    () =>
      Effect.gen(function* () {
        const acquiring = Promise.withResolvers<AbortSignal>();
        const port = Promise.withResolvers<never>();
        const aborted = vi.fn(() =>
          port.reject(makeZerospinError('node-tab-detached')),
        );
        const acquire = vi
          .spyOn(workerPorts, 'acquireWorkerPort')
          .mockImplementation(({ signal }) => {
            signal.addEventListener('abort', aborted, { once: true });
            acquiring.resolve(signal);
            return port.promise;
          });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => acquire.mockRestore()),
        );

        const onProtocolFailure = vi.fn();
        const connection = makeStandaloneAggregateConnection({
          sessionId,
          signal: new AbortController().signal,
          sharedWorkerUrl,
          key: 'scope-owned',
          attachment: {},
          onProtocolFailure,
        });
        const replica: IAggregateReplica = {
          beginAttachment: vi.fn(),
          pendingCommands: () => [],
          view: vi.fn(),
          reset: async () => {},
          state: vi.fn(),
          attachmentReady: async () => {},
          connectionFailed: vi.fn(),
          recoveryWarning: vi.fn(),
        };
        const startup = yield* connection
          .start(replica)
          .pipe(Effect.scoped, Effect.forkChild);
        const signal = yield* Effect.promise(() => acquiring.promise);
        yield* Fiber.interrupt(startup);
        expect(signal.aborted).toBe(true);
        expect(aborted).toHaveBeenCalledOnce();
        expect(replica.view).not.toHaveBeenCalled();
        expect(onProtocolFailure).not.toHaveBeenCalled();
        expect(connection.stagedCommandAttachment('node_test')).toBeNull();
      }),
  );

  it('constructs all three connections without starting transport or authentication', () => {
    const { signal } = new AbortController();
    const observeAbort = vi.spyOn(signal, 'addEventListener');
    const common = {
      sessionId,
      sharedWorkerUrl,
      signal,
      onProtocolFailure: vi.fn(),
    };
    const getAdmission = vi.fn(async () => {
      throw new Error('Unexpected admission');
    });
    const user = {
      ...common,
      userId: 'player',
      revision: 1,
      offline: false,
      getAdmission,
    };
    const {
      apiUrl,
      publishableKey,
      systemName,
      sessionName,
      aggregateId,
      aggregateName,
      aggregateVersion,
    } = counterSnapshot.identity;
    const request = { apiUrl, publishableKey, systemName, sessionName };
    const aggregate = makeConnectedAggregateConnection({
      ...user,
      aggregateId,
      request: {
        ...request,
        aggregateName,
        aggregateVersion,
        lock: makeAggregateSessionLock(aggregateDefinition),
      },
    });
    const { serviceName, serviceVersion } = serviceIdentity;
    const service = makeConnectedServiceConnection({
      ...user,
      request: {
        ...request,
        serviceName,
        serviceVersion,
        lock: makeServiceSessionLock(serviceDefinition),
      },
    });
    const standalone = makeStandaloneAggregateConnection({
      ...common,
      key: 'local',
      attachment: {},
    });
    for (const connection of [aggregate, service, standalone]) {
      expect(connection.stagedCommandAttachment('node_test')).toBeNull();
    }
    expect(standalone.journalIdentityKey?.()).toBe('local');
    expect(getAdmission).not.toHaveBeenCalled();
    expect(observeAbort).not.toHaveBeenCalled();
    observeAbort.mockRestore();
  });

  /*
   * 1. Submit the second command before installing the first allocation.
   * 2. Replace the attachment while the second and then third calls are in flight.
   * 3. Retry the fourth command offline and release its waiter on installation.
   */
  it.effect(
    'submits past uncovered commands and waits for installed allocations across attachment changes',
    () =>
      Effect.gen(function* () {
        const command = { ...aggregateInput, sessionIndex: 1 };
        let pending = [command];
        let available = false;
        let current = true;
        const sent: number[] = [];
        const reportFailure = vi.fn();
        const secondOffered = Promise.withResolvers<void>();
        const secondReturn = Promise.withResolvers<void>();
        const replacementRetried = Promise.withResolvers<void>();
        const subscriber = makeOutboxSubscriber({
          schema: AggregateNodeCommandSchema,
          check: () => {},
          receive: async commands => {
            const index = commands[0]!.sessionIndex;
            sent.push(index);
            if (index === 2) {
              secondOffered.resolve();
              await secondReturn.promise;
            }
            if (index === 4) replacementRetried.resolve();
          },
        });
        const handoff = yield* makeSessionCommandHandoff({
          readPending: () => pending,
          prepare: row => Effect.succeed(row),
          attachment: () =>
            available
              ? {
                  subscriber: async () => subscriber,
                  isCurrent: () => current,
                }
              : null,
          reportFailure,
          isActive: () => true,
          context: Context.empty(),
          originating: () => {},
          changed: () => {},
        });

        // 1 — Transport can advance while the first allocation is still unknown.
        handoff.observe();
        yield* Effect.yieldNow;
        expect(pending).toHaveLength(1);
        expect(sent).toEqual([]);
        available = true;
        pending.push({ ...command, sessionIndex: 2 });
        handoff.observe();
        const installed = vi.fn();
        const firstWaiting = handoff.waitForRetention(1).then(installed);
        yield* Effect.promise(() => secondOffered.promise);
        expect(sent).toEqual([1, 2]);
        expect(installed).not.toHaveBeenCalled();
        expect(handoff.pendingCount()).toBe(2);
        pending.shift();
        handoff.installed(1);
        yield* Effect.promise(() => firstWaiting);
        expect(installed).toHaveBeenCalledOnce();

        // 2 — Each reset rejects its own waiter even if the transport has yet to settle.
        const waiting = handoff.waitForRetention(2);
        current = false;
        handoff.reset();
        secondReturn.resolve();
        const replaced = { code: 'outbox-source-replaced' };
        yield* Effect.promise(() =>
          expect(waiting).rejects.toMatchObject(replaced),
        );
        expect(handoff.pendingCount()).toBe(1);

        const thirdOffered = Promise.withResolvers<void>();
        const thirdReply = Promise.withResolvers<never>();
        const receive = vi
          .spyOn(subscriber, 'receive')
          .mockImplementationOnce(async () => {
            thirdOffered.resolve();
            return thirdReply.promise;
          });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => receive.mockRestore()),
        );
        current = true;
        pending = [{ ...command, sessionIndex: 3 }];
        handoff.observe();
        yield* Effect.promise(() => thirdOffered.promise);
        const retiredWaiting = handoff.waitForRetention(3);
        handoff.reset();
        yield* Effect.promise(() =>
          expect(retiredWaiting).rejects.toMatchObject(replaced),
        );

        // 3 — The fourth command must reach the subscriber before the third call rejects.
        vi.stubGlobal('navigator', { onLine: false });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => vi.unstubAllGlobals()),
        );
        const replacementOffered = Promise.withResolvers<void>();
        receive.mockImplementationOnce(async () => {
          replacementOffered.resolve();
          throw Object.assign(new Error('Offline'), { retryable: true });
        });
        pending = [{ ...command, sessionIndex: 4 }];
        const replacementWaiting = handoff.waitForRetention(4);
        handoff.observe();
        yield* Effect.promise(() => replacementOffered.promise);
        expect(receive).toHaveBeenCalledTimes(2);
        thirdReply.reject(new Error('Retired transport rejected'));
        yield* TestClock.adjust('250 millis');
        yield* Effect.promise(() => replacementRetried.promise);
        expect(receive).toHaveBeenCalledTimes(3);
        expect(handoff.pendingCount()).toBe(1);
        pending = [];
        handoff.installed(4);
        expect(yield* Effect.promise(() => replacementWaiting)).toBeUndefined();
        yield* handoff.dispose;
        expect(pending).toHaveLength(0);
        expect(reportFailure).not.toHaveBeenCalled();
      }),
  );
});
