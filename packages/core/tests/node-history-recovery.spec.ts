import { assert, describe, expect, it } from '@effect/vitest';
import { shouldResetConnectedNode } from '@zerospin/browser/Node/shouldResetConnectedNode';
import { makeStandaloneWorkerRuntime } from '@zerospin/browser/StandaloneNode/makeStandaloneWorkerRuntime';
import {
  StandaloneBrowserSessionApi,
  type IStandaloneSessionAttachment,
} from '@zerospin/browser/StandaloneNode/StandaloneBrowserSessionApi';
import { standaloneStorageKey } from '@zerospin/browser/StandaloneNode/standaloneIdentity';
import { StandaloneSharedWorkerApi } from '@zerospin/browser/StandaloneNode/StandaloneSharedWorkerApi';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { acceptAggregateOriginalTx } from '@zerospin/core/AggregateNode/acceptAggregateOriginalTx';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import {
  aggregateNodeCommands,
  aggregateNodeMetadata,
  aggregateNodeTables,
} from '@zerospin/core/AggregateNode/aggregateNodeTables';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import {
  readAggregateFinalCommand,
  readAggregateNodeCommand,
} from '@zerospin/core/AggregateNode/readAggregateNodeRecord';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import type { IAggregateResourceRequest } from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import type {
  IContractInput,
  IContractProgramInput,
} from '@zerospin/core/contracts/types';
import { compileSqliteTableDefinition } from '@zerospin/core/drizzle/definition/compileSqliteTableDefinition';
import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { ActorDeltaSchema } from '@zerospin/core/models/ActorDeltaSchema';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { modelRef } from '@zerospin/core/models/modelRef';
import { makeMigratableNodeDatabase } from '@zerospin/core/Node/makeMigratableNodeDatabase';
import { makeNodeSqlGate } from '@zerospin/core/Node/makeNodeSqlGate';
import { nodeMigrationLedger } from '@zerospin/core/Node/nodeMigrationLedger';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import { readServiceNodeCommand } from '@zerospin/core/ServiceNode/readServiceNodeRecord';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import { serviceOutcomeMigration } from '@zerospin/core/ServiceNode/serviceNodeDatabase';
import {
  serviceNodeCommands,
  serviceNodeMetadata,
} from '@zerospin/core/ServiceNode/serviceNodeTables';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { serviceCheckpointView } from '@zerospin/core/serviceSession/serviceCheckpointView';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { executeStandaloneNext } from '@zerospin/core/StandaloneNode/executeStandaloneNext';
import type { ISystem } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeNodeCommandInputConflictError,
  makeZerospinError,
} from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { RpcStub } from 'capnweb';
import { isNotNull, sql } from 'drizzle-orm';
import {
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import { vi } from 'vitest';

import { gameSessionDefinition } from '../../../examples/tic-tac-toe/src/gameSessionDefinition.ts';
import { game } from '../../../examples/tic-tac-toe/src/gameV1.ts';
import { openMemory, openTestDb } from '../../../tests/support/openTestDb.ts';
import { aggregateCheckpointView } from '../src/aggregateSession/aggregateCheckpointView.ts';

import {
  assignedA,
  assignedB,
  baselineResource,
  counterV1,
  models,
} from './fixtures/recovery/counter.ts';
import { readServiceFinalCommand } from './fixtures/recovery/legacyServiceFinal.ts';
import { LegacyServiceNode } from './fixtures/recovery/LegacyServiceNode.ts';
import { legacyServiceNodeDatabase } from './fixtures/recovery/legacyServiceNodeDatabase.ts';
import { seedAggregateNodeVersion25 } from './fixtures/recovery/seedAggregateNodeVersion25.ts';
import {
  fixtureView,
  seedPagedAggregateNode,
} from './fixtures/recovery/seedPagedAggregateNode.ts';
import { nodeDb, openReplica } from './nodeDb.ts';

const privateFailure = {
  _tag: 'ZerospinError' as const,
  code: 'history-rejected',
  scope: 'contract' as const,
  message: 'Only the originating input recovers this failure',
  status: null,
  extra: { detail: 'private B failure' },
};

const member = { actorName: 'member', actorVersion: 1, sessionName: 'history' };
const connection = {
  ...member,
  apiUrl: 'https://history.example',
  publishableKey: 'pub_history',
  systemName: 'history',
  definitionHash: 'history',
};
const author = makeIdentity({ memberId: primitives.text() });
const historyPayload = { label: primitives.text(), authorId: author.memberId };
const historyModels = {
  counter: { model: counterV1, fields: ['amount'] },
} as const;
const increment = { update: counterV1.operations.update };
const record = {
  version: 1,
  payload: historyPayload,
  result: Schema.String,
  models: historyModels,
  operations: increment,
  program: ({
    db,
    payload,
    operations,
  }: IContractProgramInput<
    IContractInput<
      typeof historyPayload,
      IProjectedReadModels<typeof historyModels>
    >,
    typeof increment
  >) =>
    Effect.gen(function* () {
      const counter = yield* db.findFirst(counterV1);
      if (counter) {
        yield* operations.update({
          resourceId: counter.id,
          attributes: { amount: counter.amount + 1 },
        });
      }
      return payload.label;
    }),
} as const;
const aggregateRecord = makeContract({
  definition: defineAggregateContract('record'),
  ...record,
});
const serviceRecord = makeContract({
  definition: defineServiceContract('record'),
  ...record,
  result: Schema.NullOr(record.result),
});
const aggregateRelease = makeAggregate({
  definition: defineAggregate({ name: 'history' }),
  version: 1,
  models,
  contracts: { record: aggregateRecord },
  actors: {},
});
const serviceRelease = makeService({
  definition: defineService({ name: 'history' }),
  version: 1,
  models,
  contracts: { record: serviceRecord },
  actors: {},
});
const aggregate = makeAggregateSessionDefinition<ISystem>()({
  identity: author,
  ...member,
  systemName: 'history',
  aggregateName: aggregateRelease.name,
  aggregateVersion: aggregateRelease.version,
  models,
  contracts: aggregateRelease.contracts,
});
const service = makeServiceSessionDefinition({
  identity: author,
  ...member,
  systemName: 'history',
  serviceName: serviceRelease.name,
  serviceVersion: serviceRelease.version,
  models,
  contracts: serviceRelease.contracts,
});
const aggregateIdentity = {
  ...connection,
  aggregateName: aggregate.aggregateName,
  aggregateVersion: aggregate.aggregateVersion,
  aggregateId: 'history',
  claims: {
    aggregateId: 'history',
    identity: { memberId: 'member' },
    identityBindings: aggregate.identityBindings,
    projection: {},
  },
};
const serviceIdentity = {
  ...connection,
  serviceName: service.serviceName,
  serviceVersion: service.serviceVersion,
  claims: {
    identity: { memberId: 'member' },
    identityBindings: service.identityBindings,
  },
};
const aggregateLock = makeAggregateSessionLock(aggregate);
const serviceLock = makeServiceSessionLock(service);
const baseline = {
  dispositionChainHash: '0'.repeat(64),
  resolvedThrough: 0,
  resources: [baselineResource],
};

function openAggregate(
  db: ReturnType<typeof nodeDb>,
  definitionHash = aggregateIdentity.definitionHash,
) {
  return Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const view = yield* Effect.promise(() =>
      makeAggregateNodeOptimisticView({
        sessionDefinition: aggregate,
        openMemory,
        runSync: Effect.runSyncWith(context),
      }),
    );
    const node = new AggregateNode(
      db,
      {
        identity: { ...aggregateIdentity, definitionHash },
        lock: aggregateLock,
      },
      view,
      aggregate,
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
    return node;
  });
}

function openServiceNode<N extends ServiceNode>(
  db: ReturnType<typeof nodeDb>,
  Node: new (...args: ConstructorParameters<typeof ServiceNode>) => N,
  definitionHash = serviceIdentity.definitionHash,
) {
  return Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const view = yield* Effect.promise(() =>
      makeServiceNodeOptimisticView({
        sessionDefinition: service,
        openMemory,
        runSync: Effect.runSyncWith(context),
      }),
    );
    const node = new Node(
      db,
      { identity: { ...serviceIdentity, definitionHash }, lock: serviceLock },
      view,
      service,
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
    return node;
  });
}

function openService(
  db: ReturnType<typeof nodeDb>,
  definitionHash = serviceIdentity.definitionHash,
) {
  return openServiceNode(db, LegacyServiceNode, definitionHash);
}

const aggregateVersion25 = Effect.gen(function* () {
  const storage = yield* openTestDb({});
  const client = storage.db.$client;
  const db = nodeDb(client);
  const definition = { identity: aggregateIdentity, lock: aggregateLock };
  yield* Effect.promise(() =>
    seedAggregateNodeVersion25({
      db,
      definition,
      session: aggregate,
      baseline: { ...baseline, aggregateIndex: 0 },
    }),
  );
  const gate = makeNodeSqlGate(db, cause => {
    throw cause;
  });
  const accept = (command: IAggregateNodeCommand) =>
    gate.transaction(async () => {
      const { original } = await acceptAggregateOriginalTx({
        nodeTables: aggregateNodeTables,
        db,
        definition,
        command,
        release: aggregate.contracts.record,
        blockedWork: () => false,
      });
      const { sessionId, sessionIndex, nodeId, nodeIndex, pushIndex } =
        original;
      return { sessionId, sessionIndex, nodeId, nodeIndex, pushIndex };
    });
  return { db, client, accept };
});

const serviceHistory = Effect.gen(function* () {
  const storage = yield* openTestDb({});
  const db = nodeDb(storage.db.$client);
  const node = yield* openService(db);
  yield* Effect.promise(async () => {
    await node.initializeConnectedStorage();
    await node.initializeBaseline({ ...baseline, serviceIndex: 0 });
  });
  return { db, node, client: storage.db.$client };
});

// Raw values keep comparisons valid even while a migration renames the payload column.
function readStorage(db: ReturnType<typeof nodeDb>) {
  return Promise.all([
    db.values(sql`SELECT * FROM commands ORDER BY nodeIndex`),
    db.values(sql`SELECT * FROM nodeMetadata`),
    db.values(sql`SELECT * FROM counter`),
  ]);
}

async function readUpgradeState(db: ReturnType<typeof nodeDb>) {
  const schema = await db.values<[string, string]>(
    sql`SELECT name, sql FROM sqlite_master ORDER BY name`,
  );
  return {
    storage: await readStorage(db),
    ledger: schema.some(([name]) => name === 'applied_migrations')
      ? await db
          .select()
          .from(nodeMigrationLedger)
          .orderBy(nodeMigrationLedger.migrationId)
      : [],
    version: await db.values(sql`PRAGMA user_version`),
    schema,
  };
}

const original = {
  ...member,
  id: null,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  sessionId: 'sesn_history' as const,
  commandName: 'record',
  contractVersion: 1,
  payload: '{"authorId":"member","label":"A"}',
  stagingOutcome: {
    result: 'staged A',
    completedAt: '2026-10-26T01:00:00.000Z',
  },
};
const aggregateInput = {
  ...original,
  aggregateName: aggregateRelease.name,
  aggregateVersion: aggregateRelease.version,
  aggregateId: 'history',
  claims: aggregateIdentity.claims,
};
const serviceInput = {
  ...original,
  serviceName: 'history',
  claims: serviceIdentity.claims,
};
const secondInput = {
  sessionIndex: 2,
  payload: '{"authorId":"member","label":"B"}',
  stagingOutcome: {
    result: 'staged B',
    completedAt: '2026-10-26T01:00:01.000Z',
  },
};
const rejection = {
  id: assignedB,
  commandName: 'record',
  dispositionChainHash: '1'.repeat(64),
  failure: privateFailure,
  delta: { upserted: [], deleted: [] },
};
const success = {
  id: assignedA,
  commandName: 'record',
  dispositionChainHash: '2'.repeat(64),
  failure: null,
  delta: { upserted: [{ ...baselineResource, amount: 1 }], deleted: [] },
};
const foreign = {
  id: 'cmd_foreign' as const,
  commandName: 'foreignOnly',
  dispositionChainHash: '3'.repeat(64),
  failure: null,
  delta: { upserted: [{ ...baselineResource, amount: 2 }], deleted: [] },
};

describe('Retained command readers', () => {
  const unsafe = Number.MAX_SAFE_INTEGER + 1;
  const noExecution = {
    disposition: null,
    result: null,
    finalizedAt: null,
    executedServiceIndex: null,
    executedDispositionChainHash: null,
  };
  const inputRow = {
    id: null,
    nodeIndex: 1,
    pushIndex: 1,
    sessionId: original.sessionId,
    sessionIndex: 1,
    commandName: 'record',
    payload: original.payload,
    stagingOutcome: original.stagingOutcome,
    dispositionChainHash: null,
    exposedDelta: null,
    failure: null,
  };
  const finalRow = {
    id: assignedA,
    nodeIndex: 2,
    pushIndex: null,
    sessionId: null,
    sessionIndex: null,
    commandName: 'record',
    payload: null,
    stagingOutcome: null,
    dispositionChainHash: success.dispositionChainHash,
    exposedDelta: { upserted: [], deleted: [] },
    failure: null,
  };
  const invalidInputs = [
    { sessionId: null },
    { sessionIndex: null },
    { sessionIndex: 0 },
    { sessionIndex: unsafe },
    { nodeIndex: 0 },
    { nodeIndex: unsafe },
    { pushIndex: null },
    { pushIndex: 0 },
    { pushIndex: unsafe },
    { payload: null },
    { stagingOutcome: null },
    { dispositionChainHash: 'damaged' },
    { exposedDelta: finalRow.exposedDelta },
    { id: assignedA, failure: privateFailure },
  ];
  const invalidFinals = [
    { id: null },
    { sessionId: original.sessionId },
    { sessionIndex: 1 },
    { nodeIndex: 0 },
    { nodeIndex: unsafe },
    { dispositionChainHash: null },
    { exposedDelta: null },
    { pushIndex: 1 },
    { payload: original.payload },
    { stagingOutcome: original.stagingOutcome },
  ];
  it.each([...invalidInputs, { claims: null }, { aggregateIndex: 1 }])(
    'Aggregate refuses an original with %j',
    change => {
      const row = {
        ...inputRow,
        aggregateIndex: null,
        claims: aggregateIdentity.claims,
        ...change,
      };
      expect(() =>
        readAggregateNodeCommand(row, 'node_history', {
          identity: aggregateIdentity,
          lock: aggregateLock,
        }),
      ).toThrow(
        expect.objectContaining({ code: 'node-command-input-missing' }),
      );
    },
  );
  it.each([
    ...invalidFinals,
    { claims: aggregateIdentity.claims },
    { aggregateIndex: null },
    { aggregateIndex: 0 },
    { aggregateIndex: unsafe },
  ])('Aggregate refuses a final with %j', change => {
    const row = { ...finalRow, aggregateIndex: 1, claims: null, ...change };
    expect(() => readAggregateFinalCommand(row, 'node_history')).toThrow(
      expect.objectContaining({ code: 'node-command-final-missing' }),
    );
  });
  it.each([...invalidInputs, { serviceIndex: 1 }])(
    'Service refuses an original with %j',
    change => {
      const row = {
        ...inputRow,
        ...noExecution,
        serviceIndex: null,
        ...change,
      };
      expect(() =>
        readServiceNodeCommand(row, 'node_history', {
          identity: serviceIdentity,
          lock: serviceLock,
        }),
      ).toThrow(
        expect.objectContaining({ code: 'node-command-input-missing' }),
      );
    },
  );
  it.each([
    ...invalidFinals,
    { serviceIndex: null },
    { serviceIndex: 0 },
    { serviceIndex: unsafe },
  ])('Service refuses a final with %j', change => {
    const row = { ...finalRow, ...noExecution, serviceIndex: 1, ...change };
    expect(() => readServiceFinalCommand(row, 'node_history')).toThrow(
      expect.objectContaining({ code: 'node-command-final-missing' }),
    );
  });
});

describe('Service journal renewal', () => {
  it.effect(
    'recovers a Service journal across renewal before and after allocation',
    () =>
      Effect.gen(function* () {
        const { node } = yield* serviceHistory;
        const pending = {
          ...serviceInput,
          sessionIndex: 1,
          claims: { ...serviceInput.claims, expiresAt: 1 },
        };
        yield* Effect.promise(async () => {
          const retained = await node.accept(pending);
          expect(await node.accept(pending)).toEqual(retained);
          expect(
            await node.snapshot({ pendingCommands: [pending] }),
          ).toMatchObject({
            pushIndex: 1,
            commandCoverage: [{ ...retained, resolution: null }],
          });
        });
      }),
  );
});

it.effect.each([
  { name: 'upgrades admitted and pending originals', resolved: false },
  {
    name: 'preserves originals missing private execution evidence',
    resolved: true,
  },
])('Service version 23 $name', ({ resolved }) =>
  Effect.gen(function* () {
    const { node, db, client } = yield* serviceHistory;
    const before = yield* Effect.promise(async () => {
      await node.accept({ ...serviceInput, sessionIndex: 1 });
      await node.accept({ ...serviceInput, ...secondInput });
      await node.admitted({
        pushIndex: 1,
        admission: { _tag: 'Admitted', id: assignedA },
      });
      if (resolved) {
        await node.receiveCommand({
          ...success,
          pushIndex: 1,
          serviceIndex: 1,
          outcome: {
            _tag: 'Success',
            success: null,
            finalizedAt: new Date(42),
          },
        });
      }
      await node.setPushPaused(true);
      await node.close();
      // Reproduce the previous SQLite image with the original producer and read checkpoint.
      for (const column of [
        'executedServiceIndex',
        'executedDispositionChainHash',
        'disposition',
        'result',
        'finalizedAt',
      ]) {
        await db.run(
          sql`ALTER TABLE commands DROP COLUMN ${sql.identifier(column)}`,
        );
      }
      await db.run(sql`DELETE FROM applied_migrations WHERE migrationId = 1`);
      await db.run(sql`PRAGMA user_version = 23`);
      return readUpgradeState(db);
    });
    const interrupted = yield* openService(
      nodeDb(client, query => {
        if (query.includes('PRAGMA user_version = 24')) {
          throw new Error('Interrupted migration');
        }
      }),
    );
    yield* Effect.promise(async () => {
      await expect(
        interrupted.initializeConnectedStorage(false),
      ).rejects.toMatchObject({
        code: resolved
          ? 'node-storage-upgrade-outcome-missing'
          : 'node-storage-upgrade-invalid',
      });
      await interrupted.close();
      expect(await readUpgradeState(db)).toEqual(before);
    });
    if (resolved) return;
    const reopened = yield* openService(db);
    yield* Effect.promise(async () => {
      await reopened.initializeConnectedStorage(false);
      const after = await readUpgradeState(db);
      expect(after.version).toEqual([[24]]);
      expect(after.ledger.map(step => step.migrationId)).toEqual([0, 1]);
      expect(after.storage[0]).toEqual(
        before.storage[0].map(original => [
          ...original,
          null,
          null,
          null,
          null,
          null,
        ]),
      );
      expect(after.storage.slice(1)).toEqual(before.storage.slice(1));
      expect(await reopened.nextPush()).toBeNull();
      expect(await reopened.nextPush(true)).toMatchObject({
        pushIndex: 2,
        sessionIndex: 2,
      });
    });
  }),
);

it.effect(
  'commits Service outcomes with progress and restores them on offline reopen',
  () =>
    Effect.gen(function* () {
      const { db, node, client } = yield* serviceHistory;
      const completed = {
        ...success,
        pushIndex: 1,
        serviceIndex: 1,
        outcome: {
          _tag: 'Success' as const,
          success: { reservation: 'retained', seats: [1, 2] },
          finalizedAt: new Date(42),
        },
      };
      const failed = {
        ...rejection,
        pushIndex: 2,
        serviceIndex: 2,
        outcome: {
          _tag: 'Failure' as const,
          failure: privateFailure,
          finalizedAt: new Date(43),
        },
      };
      const pending = yield* Effect.promise(async () => {
        await node.accept({ ...serviceInput, sessionIndex: 1 });
        await node.accept({ ...serviceInput, ...secondInput });
        const pending = await node.accept({
          ...serviceInput,
          sessionIndex: 3,
        });
        await node.close();
        return pending;
      });
      const interruption = new Error(
        'interrupted before second progress write',
      );
      let progressWrites = 0;
      const interrupted = yield* openService(
        nodeDb(client, query => {
          if (
            query.startsWith('update "nodeMetadata"') &&
            ++progressWrites === 2
          ) {
            throw interruption;
          }
        }),
      );
      yield* Effect.promise(async () => {
        await interrupted.initializeConnectedStorage(false);
        const before = await readStorage(db);
        await expect(
          interrupted.receiveCommand(completed, failed),
        ).rejects.toMatchObject({ cause: interruption });
        await interrupted.close();
        expect(await readStorage(db)).toEqual(before);
      });
      const retry = yield* openService(db);
      yield* Effect.promise(async () => {
        await retry.initializeConnectedStorage(false);
        expect(await retry.synchronizationProgress()).toMatchObject({
          metadata: { serviceIndex: 0, admittedThroughPushIndex: 0 },
          outcomeIndex: 0,
        });
        await retry.receiveCommand(completed, failed);
        await retry.close();
      });
      const reopened = yield* openService(db);
      yield* Effect.promise(async () => {
        await reopened.initializeConnectedStorage(false);
        expect(await reopened.synchronizationProgress()).toMatchObject({
          metadata: {
            nodeId: pending.nodeId,
            serviceIndex: 2,
            dispositionChainHash: failed.dispositionChainHash,
            admittedThroughPushIndex: 2,
          },
          outcomeIndex: 2,
        });
        expect(await reopened.nextPush()).toMatchObject({
          ...serviceInput,
          ...pending,
          id: null,
          sessionIndex: 3,
        });
        expect(await reopened.readSubmissions({ limit: 3 })).toMatchObject([
          { pushIndex: 3, id: null, serviceIndex: null, outcome: null },
          {
            pushIndex: 2,
            id: assignedB,
            serviceIndex: 2,
            outcome: failed.outcome,
          },
          {
            pushIndex: 1,
            id: assignedA,
            serviceIndex: 1,
            outcome: completed.outcome,
          },
        ]);
        const before = await readStorage(db);
        await reopened.receiveCommand(completed, failed);
        await expect(
          reopened.receiveCommand({
            ...completed,
            outcome: { ...completed.outcome, finalizedAt: new Date(44) },
          }),
        ).rejects.toMatchObject({ code: 'node-outcome-conflict' });
        expect(await readStorage(db)).toEqual(before);
      });
    }),
);

it.effect.each([
  { name: 'service index', change: { serviceIndex: 2 } },
  {
    name: 'disposition chain hash',
    change: { dispositionChainHash: 'f'.repeat(64) },
  },
  { name: 'command name', change: { commandName: 'other' } },
  {
    name: 'failure',
    change: { failure: { ...privateFailure, code: 'other' } },
  },
])(
  'refuses to resume a Service push after its selected $name changes',
  ({ change }) =>
    Effect.gen(function* () {
      const { db, node } = yield* serviceHistory;
      const before = yield* Effect.promise(async () => {
        await node.accept({ ...serviceInput, sessionIndex: 1 });
        await node.receiveCommand({
          ...rejection,
          pushIndex: 1,
          serviceIndex: 1,
          outcome: {
            _tag: 'Failure',
            failure: privateFailure,
            finalizedAt: new Date(42),
          },
        });
        await node.close();
        await db
          .update(serviceNodeCommands)
          .set(change)
          .where(isNotNull(serviceNodeCommands.serviceIndex));
        return readStorage(db);
      });
      const reopened = yield* openService(db);
      yield* Effect.promise(async () => {
        await reopened.initializeConnectedStorage(false);
        await expect(reopened.synchronizationProgress()).rejects.toMatchObject({
          code: 'node-outcome-conflict',
        });
        expect(await readStorage(db)).toEqual(before);
      });
    }),
);

it.effect(
  'refuses to upgrade a v25 original with different retained claims',
  () =>
    Effect.gen(function* () {
      const { accept, db } = yield* aggregateVersion25;
      const before = yield* Effect.promise(async () => {
        await accept({ ...aggregateInput, sessionIndex: 1 });
        await db.update(aggregateNodeCommands).set({
          claims: {
            ...aggregateInput.claims,
            identity: { memberId: 'other' },
          },
        });
        return readUpgradeState(db);
      });
      const candidate = yield* openAggregate(db);
      yield* Effect.promise(async () => {
        await expect(
          candidate.initializePagedStorage(false),
        ).rejects.toMatchObject({
          code: 'node-command-identity-mismatch',
        });
        expect(await readUpgradeState(db)).toEqual(before);
      });
    }),
);

const conflictingFinals = [
  { field: 'missing push', change: { pushIndex: 3 } },
  { field: 'already assigned id', change: { pushIndex: 1 } },
  { field: 'commandName', change: { commandName: 'other' } },
  { field: 'id', change: { id: assignedA } },
  { field: 'failure', change: { failure: null } },
  { field: 'delta', change: { delta: success.delta } },
  {
    field: 'dispositionChainHash',
    change: { dispositionChainHash: success.dispositionChainHash },
  },
];
const invalidRepair = [
  { resolvedThrough: -1 },
  { resolvedThrough: 0.5 },
  { resolvedThrough: 2 },
  { dispositionChainHash: 'damaged' },
];
const refusedOpens = [
  {
    name: 'missing producer',
    sql: sql`DELETE FROM nodeMetadata`,
    code: 'node-storage-identity-mismatch',
  },
  {
    name: 'ambiguous producer',
    sql: sql`INSERT INTO nodeMetadata SELECT * FROM nodeMetadata`,
    code: 'node-storage-identity-mismatch',
  },
  {
    name: 'unrecognized upload prerequisite on an original',
    sql: sql`ALTER TABLE commands ADD COLUMN requiredUpload TEXT NOT NULL DEFAULT 'upload_one'`,
    code: 'node-storage-upgrade-upload-pending',
  },
  {
    name: 'unexpected index',
    sql: sql`CREATE INDEX unexpected_connected_storage ON commands (sessionIndex)`,
    code: 'node-storage-upgrade-schema-mismatch',
  },
];

it.effect.each([
  ...refusedOpens,
  {
    name: 'pre-cutover version',
    sql: sql`PRAGMA user_version = 24`,
    code: 'node-storage-upgrade-history-invalid',
  },
  {
    name: 'changed Aggregate ID',
    sql: sql`UPDATE nodeMetadata SET aggregateId = 'other'`,
    code: 'node-storage-identity-mismatch',
  },
])(
  'keeps v25 originals intact on unsafe upgrade ($name)',
  ({ sql: statement, code }) =>
    Effect.gen(function* () {
      const { db, accept } = yield* aggregateVersion25;
      const candidate = yield* openAggregate(db);
      yield* Effect.promise(async () => {
        await accept({ ...aggregateInput, sessionIndex: 1 });
        await db.run(statement);
        const before = await readUpgradeState(db);
        const failed = await candidate
          .initializePagedStorage(false)
          .catch(error => error);
        expect(failed).toMatchObject({ code });
        expect(
          shouldResetConnectedNode({ failure: failed, attempted: false }),
        ).toBe(false);
        expect(await readUpgradeState(db)).toEqual(before);
      });
    }),
);

it.effect(
  'keeps v25 originals intact when the Session definition changes',
  () =>
    Effect.gen(function* () {
      const { db, accept } = yield* aggregateVersion25;
      const candidate = yield* openAggregate(db, 'different');
      yield* Effect.promise(async () => {
        await accept({ ...aggregateInput, sessionIndex: 1 });
        const before = await readUpgradeState(db);
        const failed = await candidate
          .initializePagedStorage(false)
          .catch(error => error);
        expect(failed).toMatchObject({
          code: 'node-storage-identity-mismatch',
        });
        expect(
          shouldResetConnectedNode({ failure: failed, attempted: false }),
        ).toBe(false);
        expect(await readUpgradeState(db)).toEqual(before);
      });
    }),
);

type IHistoryNode = LegacyServiceNode;

const histories = [
  {
    name: 'ServiceNode',
    history: serviceHistory,
    database: legacyServiceNodeDatabase,
    baselineVersion: 23,
    open: openService,
    input: serviceInput,
    commands: serviceNodeCommands,
    metadata: serviceNodeMetadata,
    index: 'serviceIndex',
    expected: 'expectedServiceIndex',
    position1: { serviceIndex: 1 },
    position2: { serviceIndex: 2 },
    position3: { serviceIndex: 3 },
    refusals: [
      {
        name: 'pre-cutover version',
        sql: sql`PRAGMA user_version = 22`,
        code: 'node-storage-upgrade-history-invalid',
      },
    ],
  },
] as const;

describe.each(histories)('$name immutable history', setup => {
  const {
    input,
    commands,
    metadata,
    index,
    expected,
    position1,
    position2,
    position3,
  } = setup;
  const initialized: Effect.Effect<
    {
      node: IHistoryNode;
      db: ReturnType<typeof nodeDb>;
      client: ISqliteClient;
    },
    unknown,
    Scope.Scope
  > = setup.history;
  const reopen: (
    db: ReturnType<typeof nodeDb>,
    definitionHash?: string,
  ) => Effect.Effect<IHistoryNode, unknown, Scope.Scope> = setup.open;

  it.effect(
    'reopens an interrupted upgrade with the same pending original and producer progress',
    () =>
      Effect.gen(function* () {
        const { db, node, client } = yield* initialized;
        const { baselineVersion, database } = setup;
        const released =
          setup.name === 'ServiceNode' ? [serviceOutcomeMigration] : [];
        const nextVersion = baselineVersion + released.length + 1;
        const before = yield* Effect.promise(async () => {
          await node.accept({ ...input, sessionIndex: 1 });
          await node.accept({ ...input, ...secondInput });
          await node.admitted({
            pushIndex: 1,
            admission: { _tag: 'Admitted', id: assignedA },
          });
          await node.setPushPaused(true);
          const pending = await node.nextPush(true);
          expect(pending).toMatchObject({
            ...secondInput,
            pushIndex: 2,
            claims: input.claims,
          });
          await node.close();
          return { pending, state: await readUpgradeState(db) };
        });
        const candidate = makeMigratableNodeDatabase({
          baselineVersion,
          publishedBaselineTables: [metadata, commands],
          tables: [
            metadata,
            commands,
            sqliteTable('migration_marker', { value: integer().notNull() }),
          ],
          migrations: [
            ...released,
            {
              id: released.length + 1,
              name: 'marker',
              sql: [
                'CREATE TABLE "migration_marker" ("value" integer NOT NULL)',
              ],
            },
          ],
        });
        // Substitute only the next declaration. Both opens run the real Node and SQLite transactions.
        const installed = vi
          .spyOn(database, 'initializeSchema')
          .mockImplementation(candidate.initializeSchema);
        try {
          const interrupted = yield* reopen(
            nodeDb(client, query => {
              if (query.includes(`PRAGMA user_version = ${nextVersion}`)) {
                throw new Error('Interrupted before commit');
              }
            }),
          );
          yield* Effect.promise(async () => {
            await expect(
              interrupted.initializeConnectedStorage(false),
            ).rejects.toMatchObject({ code: 'node-storage-upgrade-invalid' });
            await interrupted.close();
            expect(await readUpgradeState(db)).toEqual(before.state);
          });
          const resumed = yield* reopen(db);
          yield* Effect.promise(async () => {
            expect(await resumed.initializeConnectedStorage(false)).toEqual({
              created: false,
            });
            const state = await readUpgradeState(db);
            expect(state.version).toEqual([[nextVersion]]);
            expect(state.ledger.map(row => row.migrationId)).toEqual([
              0,
              ...released.map(row => row.id),
              released.length + 1,
            ]);
            expect(state.storage).toEqual(before.state.storage);
            expect(await resumed.nextPush()).toBeNull();
            expect(await resumed.nextPush(true)).toEqual(before.pending);
            expect(await resumed.snapshot()).toMatchObject({
              pushIndex: 2,
              metadata: { admittedThroughPushIndex: 1 },
            });
          });
        } finally {
          installed.mockRestore();
        }
      }),
  );

  it.effect(
    'refuses a journal author that differs from the verified binding',
    () =>
      Effect.gen(function* () {
        const { db, node } = yield* initialized;
        yield* Effect.promise(async () => {
          const before = await readStorage(db);
          await expect(
            node.accept({
              ...input,
              sessionIndex: 1,
              payload: '{"authorId":"someone-else","label":"A"}',
            }),
          ).rejects.toMatchObject({
            code: 'node-command-identity-mismatch',
          });
          expect(await readStorage(db)).toEqual(before);
        });
      }),
  );

  const finalB = {
    ...rejection,
    pushIndex: 2,
    ...position1,
    ...(index === 'serviceIndex' && {
      outcome: {
        _tag: 'Failure' as const,
        failure: privateFailure,
        finalizedAt: new Date(12),
      },
    }),
  };
  const finalA = {
    ...success,
    pushIndex: 1,
    ...position2,
    ...(index === 'serviceIndex' && {
      outcome: {
        _tag: 'Success' as const,
        success: null,
        finalizedAt: new Date(13),
      },
    }),
  };

  it.effect(
    'keeps one private submission through retry, admission and terminal refusal after reload',
    () =>
      Effect.gen(function* () {
        const { node, db } = yield* initialized;
        const first = { ...input, sessionIndex: 1 };
        const refused = {
          sessionId: input.sessionId,
          sessionIndex: 2,
          commandName: input.commandName,
          failure: privateFailure,
        };
        const entry = {
          actorName: member.actorName,
          actorVersion: member.actorVersion,
          pushIndex: 1,
          [index]: null,
          serviceVersion: 1,
          sessionId: input.sessionId,
          commandName: input.commandName,
          contractVersion: 1,
          id: null,
          sessionIndex: 1,
          payload: { authorId: 'member', label: 'A' },
          stagingOutcome: {
            result: 'staged A',
            completedAt: new Date(input.stagingOutcome.completedAt),
          },
          outcome: null,
        };
        yield* Effect.promise(async () => {
          await node.accept(first);
          await node.accept(first);
          if (node instanceof LegacyServiceNode) {
            expect(await node.readSubmissions({ limit: 1 })).toEqual([entry]);
          }
          await node.admitted({
            admission: { _tag: 'Admitted', id: assignedA },
            pushIndex: 1,
          });
          if (node instanceof LegacyServiceNode) {
            expect(await node.readSubmissions({ limit: 1 })).toEqual([
              { ...entry, id: assignedA },
            ]);
          }
          await expect(
            node.admissionRejected({ ...refused, sessionIndex: 1 }),
          ).rejects.toMatchObject({ code: 'node-admission-conflict' });
          await node.receiveCommand({ ...finalA, ...position1 });
          if (node instanceof LegacyServiceNode) {
            expect(await node.readSubmissions({ limit: 1 })).toMatchObject([
              { pushIndex: 1, id: assignedA },
            ]);
          }
          await node.accept({ ...input, ...secondInput });
          await node.admissionRejected(refused);
          await node.close();
        });

        const resumed = yield* reopen(db);
        yield* Effect.promise(async () => {
          await resumed.initializeConnectedStorage(false);
          expect(resumed.status()).toMatchObject({
            blockedWork: true,
            admissionRejection: refused,
          });
          if (resumed instanceof LegacyServiceNode) {
            expect(
              await resumed.readSubmissions({ limit: 1, beforePushIndex: 2 }),
            ).toMatchObject([{ pushIndex: 1, id: assignedA }]);
            expect(await resumed.readSubmissions({ limit: 1 })).toEqual([
              {
                ...entry,
                pushIndex: 2,
                sessionIndex: 2,
                payload: { authorId: 'member', label: 'B' },
                stagingOutcome: {
                  result: 'staged B',
                  completedAt: new Date(secondInput.stagingOutcome.completedAt),
                },
                outcome: {
                  phase: 'admission',
                  _tag: 'Failure',
                  failure: privateFailure,
                },
              },
            ]);
          }
          await expect(resumed.nextPush(true)).rejects.toMatchObject({
            code: 'node-push-blocked',
          });
          const before = await readStorage(db);
          await expect(
            resumed.admitted({
              admission: { _tag: 'Admitted', id: assignedB },
              pushIndex: 2,
            }),
          ).rejects.toMatchObject({ code: 'node-admission-conflict' });
          await expect(
            resumed.receiveCommand({ ...finalB, ...position2 }),
          ).rejects.toMatchObject({ code: 'node-outcome-conflict' });
          expect(await readStorage(db)).toEqual(before);
        });
      }),
  );

  /*
   * 1. Refuse a gap in selected history, then reopen the same storage.
   * 2. Recover B's private failure while A remains unresolved.
   * 3. Reopen again, fill A's gap and redeliver an original and a final.
   */
  it.effect(
    'reopens after a selected gap and advances outcomeIndex only through contiguous pushes',
    () =>
      Effect.gen(function* () {
        const commandA = { ...input, sessionIndex: 1 };
        const commandB = { ...input, ...secondInput };
        const { node, db } = yield* initialized;
        const retainedA = yield* Effect.promise(() => node.accept(commandA));
        const retainedB = yield* Effect.promise(() => node.accept(commandB));
        const pendingCommands = [
          { ...commandA, ...retainedA },
          { ...commandB, ...retainedB },
        ];
        const originals = yield* Effect.promise(() =>
          db.select().from(commands).orderBy(commands.nodeIndex),
        );

        // 1 — Even the assigned id must roll back with a missing selected position.
        yield* Effect.promise(async () => {
          const before = await readStorage(db);
          await expect(
            node.receiveCommand({ ...finalB, ...position2 }),
          ).rejects.toMatchObject({
            code: 'node-execution-gap',
            extra: { [expected]: 1 },
          });
          expect(await readStorage(db)).toEqual(before);
          expect(node.status().blockedWork).toBe(true);
          await node.close();
        });
        const resumed = yield* reopen(db);

        // 2 — Late admission for B cannot skip the unresolved private outcome for A.
        yield* Effect.promise(async () => {
          expect(await resumed.initializeConnectedStorage(false)).toEqual({
            created: false,
          });
          expect(
            await db.values(
              sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('commandDependencies', 'uploadRequirements')`,
            ),
          ).toEqual([]);
          await resumed.receiveCommand(finalB);
          const snapshot = await resumed.snapshot({ pendingCommands });
          expect(snapshot).toMatchObject({
            nodeIndex: 3,
            pushIndex: 2,
            outcomeIndex: 0,
            metadata: { [index]: 1, admittedThroughPushIndex: 2 },
            resources: [{ amount: 1 }],
          });
          expect(snapshot.commandCoverage).toEqual([
            { ...retainedA, commandName: 'record', resolution: null },
            {
              ...retainedB,
              commandName: 'record',
              resolution: {
                id: assignedB,
                commandName: 'record',
                [index]: 1,
                failure: privateFailure,
              },
            },
          ]);
          expect((await resumed.snapshot()).commandCoverage).toEqual([]);
          const before = await readStorage(db);
          await resumed.admitted({
            admission: { _tag: 'Admitted', id: assignedB },
            pushIndex: 2,
          });
          expect(await readStorage(db)).toEqual(before);
          expect(await resumed.nextPush()).toBeNull();
          await resumed.close();
        });

        // 3 — The selected order is B then A, but the producer order remains A then B.
        const recovered = yield* reopen(db);
        yield* Effect.promise(async () => {
          expect(await recovered.initializeConnectedStorage(false)).toEqual({
            created: false,
          });
          expect(await recovered.snapshot({ pendingCommands })).toMatchObject({
            outcomeIndex: 0,
            metadata: { [index]: 1, admittedThroughPushIndex: 2 },
          });
          await recovered.receiveCommand(finalA);
          expect(await recovered.snapshot({ pendingCommands })).toMatchObject({
            nodeIndex: 4,
            pushIndex: 2,
            outcomeIndex: 2,
            metadata: { [index]: 2, admittedThroughPushIndex: 2 },
            resources: [{ amount: 1 }],
          });
          const history = await recovered.history({
            afterNodeIndex: 0,
            limit: 10,
          });
          expect(history.slice(0, 2)).toEqual([
            {
              ...originals[0],
              id: assignedA,
              ...(index === 'serviceIndex' && {
                executedServiceIndex: 2,
                executedDispositionChainHash: finalA.dispositionChainHash,
                disposition: 'Success',
                result: 'null',
                finalizedAt: 13,
              }),
            },
            {
              ...originals[1],
              id: assignedB,
              ...(index === 'serviceIndex' && {
                executedServiceIndex: 1,
                executedDispositionChainHash: finalB.dispositionChainHash,
                disposition: 'Failure',
                result: JSON.stringify(privateFailure),
                finalizedAt: 12,
              }),
            },
          ]);
          expect(history).toMatchObject([
            { nodeIndex: 1, pushIndex: 1, [index]: null },
            { nodeIndex: 2, pushIndex: 2, [index]: null },
            { id: assignedB, nodeIndex: 3, pushIndex: null, [index]: 1 },
            { id: assignedA, nodeIndex: 4, pushIndex: null, [index]: 2 },
          ]);
          expect(
            await recovered.history({ afterNodeIndex: 2, limit: 1 }),
          ).toEqual([history[2]]);
          const before = await readStorage(db);
          await recovered.receiveCommand(finalB);
          expect(await recovered.accept(commandA)).toEqual(retainedA);
          expect(await readStorage(db)).toEqual(before);
        });
      }),
  );

  /*
   * 1. Leave a gap after the first valid final and verify the entire write rolls back.
   * 2. Reopen the same file and retry both finals in order.
   */
  it.effect(
    'rolls back an entire batch on a later gap and retries after reopening',
    () =>
      Effect.gen(function* () {
        const { node, db } = yield* initialized;
        const first = { ...finalA, ...position1 };
        yield* Effect.promise(async () => {
          await node.accept({ ...input, sessionIndex: 1 });
          await node.accept({ ...input, ...secondInput });
          const before = await readStorage(db);
          // 1 — A partial commit would leave A visible despite B's gap.
          await expect(
            node.receiveCommand(first, { ...finalB, ...position3 }),
          ).rejects.toMatchObject({
            code: 'node-execution-gap',
            extra: { [expected]: 2 },
          });
          await expect(node.receiveCommand(first)).rejects.toMatchObject({
            code: 'node-synchronization-blocked',
          });
          expect(await readStorage(db)).toEqual(before);
          await node.close();
        });
        // 2 — Only a clean reopen releases the synchronization fence.
        const reopened = yield* reopen(db);
        yield* Effect.promise(async () => {
          await reopened.initializeConnectedStorage(false);
          await reopened.receiveCommand(first, { ...finalB, ...position2 });
          expect(await reopened.snapshot()).toMatchObject({
            nodeIndex: 4,
            outcomeIndex: 2,
            metadata: { [index]: 2 },
            resources: [{ amount: 1 }],
          });
        });
      }),
  );

  it.effect.each([
    {
      field: 'claims',
      change: {
        claims: { ...input.claims, identity: { memberId: 'another' } },
      },
      code: 'node-command-input-conflict',
    },
    {
      field: 'payload',
      change: { payload: input.payload },
      code: 'node-command-input-conflict',
    },
    {
      field: 'nodeIndex',
      change: { nodeIndex: 1 },
      code: 'session-staged-coordinate-conflict',
    },
    {
      field: 'id',
      change: { id: assignedA },
      code: 'session-staged-coordinate-conflict',
    },
  ])(
    'withholds B’s private failure from a request with changed $field',
    ({ change, code }) =>
      Effect.gen(function* () {
        const commandB = { ...input, ...secondInput };
        const { node, db } = yield* initialized;
        yield* Effect.promise(async () => {
          await node.accept({ ...input, sessionIndex: 1 });
          const retained = await node.accept(commandB);
          await node.receiveCommand(finalB);
          const before = await readStorage(db);
          const forged = { ...commandB, ...retained, ...change };
          await expect(
            node.snapshot({ pendingCommands: [forged] }),
          ).rejects.toMatchObject({
            code,
            extra: null,
            cause: null,
            message:
              code === 'node-command-input-conflict'
                ? makeNodeCommandInputConflictError().message
                : makeZerospinError(code).message,
          });
          expect(await readStorage(db)).toEqual(before);
          expect(
            (await node.snapshot({ pendingCommands: [commandB] }))
              .commandCoverage,
          ).toMatchObject([
            { resolution: { id: assignedB, failure: privateFailure } },
          ]);
        });
      }),
  );

  it.effect('refuses a changed retained author on push and repair', () =>
    Effect.gen(function* () {
      const { node, db } = yield* initialized;
      yield* Effect.promise(async () => {
        await node.accept({ ...input, sessionIndex: 1 });
        await node.close();
        await db.run(
          sql`UPDATE commands SET payload = '{"authorId":"someone-else","label":"A"}' WHERE pushIndex = 1`,
        );
      });
      const resumed = yield* reopen(db);
      yield* Effect.promise(async () => {
        await resumed.initializeConnectedStorage(false);
        const before = await readStorage(db);
        const failure = { code: 'node-command-identity-mismatch' };
        await expect(resumed.nextPush()).rejects.toMatchObject(failure);
        assert(resumed instanceof LegacyServiceNode);
        await expect(
          resumed.repairConnectedBaseline({ ...baseline, serviceIndex: 1 }),
        ).rejects.toMatchObject(failure);
        expect(await readStorage(db)).toEqual(before);
      });
    }),
  );

  it.effect('refuses a substituted grant before allocating an original', () =>
    Effect.gen(function* () {
      const { node, db } = yield* initialized;
      yield* Effect.promise(async () => {
        const before = await readStorage(db);
        const identityBindings = {
          record: {
            contractVersion: 1,
            identityBindings: { label: 'memberId' },
          },
        };
        await expect(
          node.accept({
            ...input,
            sessionIndex: 1,
            claims: { ...input.claims, identityBindings },
          }),
        ).rejects.toMatchObject({ code: 'node-command-identity-mismatch' });
        expect(await readStorage(db)).toEqual(before);
      });
    }),
  );

  it.effect('refuses to attach a foreign final id to a retained original', () =>
    Effect.gen(function* () {
      const commandA = { ...input, sessionIndex: 1 };
      const { node, db } = yield* initialized;
      yield* Effect.promise(async () => {
        const retained = await node.accept(commandA);
        expect(await node.nextPush()).toEqual({ ...commandA, ...retained });
        const foreignFinal = { ...foreign, ...position2 };
        await node.receiveCommand({ ...finalA, ...position1 }, foreignFinal);
        const before = await readStorage(db);
        // Redelivery compares every decoded field of the stored foreign final.
        await node.receiveCommand(foreignFinal);
        expect(await readStorage(db)).toEqual(before);
        await expect(
          node.accept({ ...commandA, ...retained, id: foreignFinal.id }),
        ).rejects.toMatchObject({ code: 'session-staged-coordinate-conflict' });
        expect(await readStorage(db)).toEqual(before);
      });
    }),
  );

  it.effect.each([...conflictingFinals, { field: index, change: position2 }])(
    'refuses a conflicting final ($field) before changing history',
    ({ change }) =>
      Effect.gen(function* () {
        const { node, db } = yield* initialized;
        yield* Effect.promise(async () => {
          await node.accept({ ...input, sessionIndex: 1 });
          await node.accept({ ...input, ...secondInput });
          await node.receiveCommand(finalB);
          const before = await readStorage(db);
          await expect(
            node.receiveCommand({ ...finalB, ...change }),
          ).rejects.toMatchObject({ code: 'node-outcome-conflict' });
          expect(await readStorage(db)).toEqual(before);
        });
      }),
  );

  if (index === 'serviceIndex') {
    it.effect.each([
      ...invalidRepair,
      { serviceIndex: -1 },
      { serviceIndex: 1.5 },
    ])('refuses an invalid repair checkpoint %j', change =>
      Effect.gen(function* () {
        const { node, db } = yield* serviceHistory;
        yield* Effect.promise(async () => {
          await node.accept({ ...input, sessionIndex: 1 });
          const before = await readStorage(db);
          await expect(
            node.repairConnectedBaseline({
              ...baseline,
              serviceIndex: 1,
              ...change,
            }),
          ).rejects.toMatchObject({ code: 'node-baseline-checkpoint-invalid' });
          expect(await readStorage(db)).toEqual(before);
        });
      }),
    );
  }

  it.effect.each([
    {
      damage: 'missing push 2',
      statement: sql`UPDATE commands SET pushIndex = 3 WHERE pushIndex = 2`,
    },
    {
      damage: 'reversed Node order',
      statement: sql`UPDATE commands SET nodeIndex = 3 WHERE pushIndex = 1`,
    },
    {
      damage: 'negative admission',
      statement: sql`UPDATE nodeMetadata SET admittedThroughPushIndex = -1`,
    },
    {
      damage: 'fractional admission',
      statement: sql`UPDATE nodeMetadata SET admittedThroughPushIndex = 1.5`,
    },
    {
      damage: 'admission beyond the last push',
      statement: sql`UPDATE nodeMetadata SET admittedThroughPushIndex = 3`,
    },
  ])('refuses repair with $damage', ({ statement }) =>
    Effect.gen(function* () {
      const { node, db } = yield* initialized;
      yield* Effect.promise(async () => {
        await node.accept({ ...input, sessionIndex: 1 });
        await node.accept({ ...input, ...secondInput });
        await db.run(statement);
        const before = await readStorage(db);
        assert(node instanceof LegacyServiceNode);
        await expect(
          node.repairConnectedBaseline({ ...baseline, serviceIndex: 1 }),
        ).rejects.toMatchObject({ code: 'node-command-input-missing' });
        expect(await readStorage(db)).toEqual(before);
      });
    }),
  );

  if (index === 'serviceIndex') {
    it.effect('refuses repair beyond the last retained original', () =>
      Effect.gen(function* () {
        const { node, db } = yield* initialized;
        assert(node instanceof LegacyServiceNode);
        yield* Effect.promise(async () => {
          await node.accept({ ...input, sessionIndex: 1 });
          await node.receiveCommand({ ...finalA, ...position1 });
          const before = await readStorage(db);
          await expect(
            node.repairConnectedBaseline({
              ...baseline,
              serviceIndex: 2,
              resolvedThrough: 2,
            }),
          ).rejects.toMatchObject({ code: 'node-command-input-missing' });
          expect(await readStorage(db)).toEqual(before);
        });
      }),
    );

    /*
     * 1. Claim recovery when a damaged checkpoint prevents a snapshot.
     * 2. Keep original allocations through repair and reconstruct private evidence.
     */
    it.effect(
      'fences submissions and restores private outcomes without replaying covered deltas',
      () =>
        Effect.gen(function* () {
          const commandA = { ...input, sessionIndex: 1 };
          const commandB = { ...input, ...secondInput };
          const { node, db } = yield* initialized;
          assert(node instanceof LegacyServiceNode);
          yield* Effect.promise(async () => {
            const retainedA = await node.accept(commandA);
            const retainedB = await node.accept(commandB);
            await node.receiveCommand(finalB, finalA, {
              ...foreign,
              ...position3,
            });
            const originals = await db
              .select()
              .from(commands)
              .where(isNotNull(commands.pushIndex));
            await node.setPushPaused(true);

            // 1 — A claimed recovery must block even an exact retry.
            const claim = vi.fn(() => true);
            node.setConnectedRecoveryHandler(claim);
            await db.update(metadata).set({ dispositionChainHash: 'damaged' });
            const damaged = await readStorage(db);
            await expect(node.snapshot()).rejects.toMatchObject({
              code: 'node-execution-checkpoint-invalid',
            });
            expect(claim).toHaveBeenCalledOnce();
            await expect(node.accept(commandA)).rejects.toMatchObject({
              code: 'node-staging-blocked',
            });
            expect(await readStorage(db)).toEqual(damaged);

            // 2 — The repaired resource already includes the historical successes.
            const release = await node.prepareReset(undefined, true);
            expect(
              await db.select({ nodeId: metadata.nodeId }).from(metadata),
            ).toEqual([{ nodeId: retainedA.nodeId }]);
            await node.repairConnectedBaseline({
              serviceIndex: 3,
              dispositionChainHash: foreign.dispositionChainHash,
              resolvedThrough: 2,
              resources: foreign.delta.upserted,
            });
            expect(await db.select().from(commands)).toEqual(originals);
            await node.receiveCommand(finalB);
            await node.receiveCommand({
              ...finalA,
              delta: {
                upserted: [{ ...baselineResource, amount: 999 }],
                deleted: [],
              },
            });
            await release(true);
            node.setConnectedRecoveryHandler(undefined);
            expect(await node.accept(commandA)).toEqual(retainedA);
            expect(
              await node.snapshot({
                pendingCommands: [
                  { ...commandA, ...retainedA },
                  { ...commandB, ...retainedB },
                ],
              }),
            ).toMatchObject({
              outcomeIndex: 2,
              metadata: {
                nodeId: retainedA.nodeId,
                [index]: 3,
                admittedThroughPushIndex: 2,
                pushPaused: true,
              },
              commandCoverage: [
                { resolution: { id: assignedA, failure: null } },
                { resolution: { id: assignedB, failure: privateFailure } },
              ],
              resources: [{ amount: 2 }],
            });
            expect(
              (await node.accept({ ...commandA, sessionIndex: 3 })).pushIndex,
            ).toBe(3);
            expect(await node.nextPush()).toBeNull();
          });
        }),
    );
  }

  it.effect(
    'refuses a changed Session definition without replacing the producer',
    () =>
      Effect.gen(function* () {
        const { node, db } = yield* initialized;
        yield* Effect.promise(() => node.accept({ ...input, sessionIndex: 1 }));
        const mismatched = yield* reopen(db, 'different');
        yield* Effect.promise(async () => {
          const before = await readUpgradeState(db);
          const failure = await mismatched
            .initializeConnectedStorage(false)
            .catch((error: unknown) => error);
          expect(failure).toMatchObject({
            code: 'node-storage-identity-mismatch',
          });
          expect(shouldResetConnectedNode({ failure, attempted: false })).toBe(
            false,
          );
          expect(await readUpgradeState(db)).toEqual(before);
        });
      }),
  );

  it.effect.each([...refusedOpens, ...setup.refusals])(
    'preserves outstanding originals on refused open ($name)',
    ({ sql: statement, code }) =>
      Effect.gen(function* () {
        const { node, db } = yield* initialized;
        yield* Effect.promise(async () => {
          await node.accept({ ...input, sessionIndex: 1 });
          await db.run(statement);
          const before = await readUpgradeState(db);
          const failure = await node
            .initializeConnectedStorage(false)
            .catch((error: unknown) => error);
          expect(failure).toMatchObject({ code });
          expect(shouldResetConnectedNode({ failure, attempted: false })).toBe(
            false,
          );
          expect(await readUpgradeState(db)).toEqual(before);
        });
      }),
  );
});

describe('Connected storage upgrades', () => {
  // This release keeps the same TypeScript property and moves the bytes to a renamed SQLite column.
  const newCommands = sqliteTable(
    'commands',
    {
      nodeIndex: integer().primaryKey(),
      id: text(),
      sessionId: text(),
      sessionIndex: integer(),
      pushIndex: integer().unique(),
      commandName: text().notNull(),
      payload: text('encodedPayload'),
      claims: text(),
      stagingOutcome: text(),
      failure: text(),
      aggregateIndex: integer().unique(),
      dispositionChainHash: text(),
      exposedDelta: text(),
    },
    table => [
      uniqueIndex('commands_session_submission')
        .on(table.sessionId, table.sessionIndex)
        .where(isNotNull(table.pushIndex)),
      uniqueIndex('commands_original_id')
        .on(table.id)
        .where(isNotNull(table.pushIndex)),
      uniqueIndex('commands_final_id')
        .on(table.id)
        .where(isNotNull(table.aggregateIndex)),
    ],
  );
  const candidate = (destination: string) =>
    makeMigratableNodeDatabase({
      baselineVersion: 25,
      tables: [aggregateNodeMetadata, newCommands],
      publishedBaselineTables: [aggregateNodeMetadata, aggregateNodeCommands],
      migrations: [
        {
          id: 1,
          name: 'store-command-payload',
          sql: ['ALTER TABLE commands RENAME COLUMN payload TO storedPayload'],
        },
        {
          id: 2,
          name: 'encode-command-payload',
          sql: [
            `ALTER TABLE commands RENAME COLUMN storedPayload TO ${destination}`,
          ],
        },
      ],
    });

  const upgrade = candidate('encodedPayload');
  const retainedProducer = (db: ReturnType<typeof nodeDb>, nodeId: string) => ({
    transaction: makeNodeSqlGate(db, () => {}).transaction,
    create: false,
    verifyBinding: async () => {
      const metadata = await db.get<{ nodeId: string }>(
        sql`SELECT nodeId FROM nodeMetadata`,
      );
      if (metadata?.nodeId !== nodeId) throw new Error('Wrong producer');
    },
    initializeProducer: async () => {
      throw new Error('Expected retained producer');
    },
  });

  /*
   * 1. Fail the ledger insert inside schema creation.
   * 2. Remove the fault and reopen the same database.
   */
  it.effect(
    'rolls back an interrupted baseline ledger stamp and creates a fresh producer on retry',
    () =>
      Effect.gen(function* () {
        const storage = yield* openTestDb({});
        // 1 — Creation must roll back both DDL and version metadata.
        const interrupted = nodeDb(storage.db.$client, query => {
          if (query.startsWith('insert into "applied_migrations"')) {
            throw new Error('Interrupted baseline ledger stamp');
          }
        });
        const node = yield* openAggregate(interrupted);
        yield* Effect.promise(async () => {
          await expect(node.initializePagedStorage()).rejects.toMatchObject({
            code: 'node-storage-upgrade-invalid',
          });
          expect(
            await interrupted.values(
              sql`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
            ),
          ).toEqual([]);
          expect(await interrupted.values(sql`PRAGMA user_version`)).toEqual([
            [0],
          ]);
          await node.close();
        });
        // 2 — The retry must create a producer from scratch.
        const reopened = yield* openAggregate(nodeDb(storage.db.$client));
        expect(
          yield* Effect.promise(() => reopened.initializePagedStorage()),
        ).toMatchObject({ created: true, needsSnapshot: true });
      }),
  );

  it.effect(
    'rejects an overlapping read table before creating durable tables',
    () =>
      Effect.gen(function* () {
        const storage = yield* openTestDb({});
        const db = nodeDb(storage.db.$client);
        yield* Effect.promise(async () => {
          const initializeProducer = vi.fn(async () => {});
          await expect(
            upgrade.initializeSchema(db, {
              transaction: makeNodeSqlGate(db, () => {}).transaction,
              create: true,
              readTables: [{ name: 'COMMANDS' }],
              verifyBinding: async () => {},
              initializeProducer,
            }),
          ).rejects.toMatchObject({
            code: 'node-storage-upgrade-schema-mismatch',
          });
          expect(initializeProducer).not.toHaveBeenCalled();
          expect(await db.values(sql`PRAGMA user_version`)).toEqual([[0]]);
          expect(
            await db.values(
              sql`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
            ),
          ).toEqual([]);
        });
      }),
  );

  /*
   * 1. Interrupt the second rename after its ledger write.
   * 2. Resume from the first committed step and compare against a fresh file.
   */
  it.effect(
    'resumes a paused producer with admitted and pending originals and preserves every byte',
    () =>
      Effect.gen(function* () {
        const { accept, db, client } = yield* aggregateVersion25;
        const freshFile = yield* openTestDb({});
        const freshDb = nodeDb(freshFile.db.$client);
        const paged = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          await accept({ ...aggregateInput, sessionIndex: 1 });
          await accept({ ...aggregateInput, ...secondInput });
          await db
            .update(aggregateNodeCommands)
            .set({ id: assignedA })
            .where(sql`${aggregateNodeCommands.pushIndex} = 1`);
          await db
            .update(aggregateNodeCommands)
            .set({ id: assignedB })
            .where(sql`${aggregateNodeCommands.pushIndex} = 2`);
          await db.insert(aggregateNodeCommands).values([
            {
              nodeIndex: 3,
              id: rejection.id,
              commandName: rejection.commandName,
              aggregateIndex: 1,
              dispositionChainHash: rejection.dispositionChainHash,
              exposedDelta: Schema.encodeSync(ActorDeltaSchema)(
                rejection.delta,
              ),
              failure: privateFailure,
            },
            {
              nodeIndex: 4,
              id: success.id,
              commandName: success.commandName,
              aggregateIndex: 2,
              dispositionChainHash: success.dispositionChainHash,
              exposedDelta: Schema.encodeSync(ActorDeltaSchema)(success.delta),
            },
          ]);
          await db.update(aggregateNodeMetadata).set({
            pushPaused: true,
            admittedThroughPushIndex: 2,
            aggregateIndex: 2,
            dispositionChainHash: success.dispositionChainHash,
          });
          await db.run(sql`UPDATE ${counterV1.drizzleSchema} SET amount = 1`);
          const pending = await accept({
            ...aggregateInput,
            sessionIndex: 3,
            payload: '{"authorId":"member","label":"Friday"}',
          });
          expect(pending.pushIndex).toBe(3);
          const before = await readStorage(db);

          // 1 — The ledger insert, column rename and version stamp must commit together.
          const interruption = new Error('Interrupted before final commit');
          const interrupted = nodeDb(client, query => {
            if (query.includes('PRAGMA user_version = 27')) throw interruption;
          });
          await expect(
            upgrade.initializeSchema(
              interrupted,
              retainedProducer(interrupted, pending.nodeId),
            ),
          ).rejects.toMatchObject({ cause: interruption });
          const intermediate = await readUpgradeState(db);
          expect(intermediate.version).toEqual([[26]]);
          expect(intermediate.ledger.map(row => row.migrationId)).toEqual([
            0, 1,
          ]);
          expect(intermediate.storage).toEqual(before);
          expect(await db.all(sql`PRAGMA table_info(commands)`)).toContainEqual(
            expect.objectContaining({ name: 'storedPayload' }),
          );

          // 2 — The same original is available under the renamed column after retry.
          await upgrade.initializeSchema(
            db,
            retainedProducer(db, pending.nodeId),
          );
          const current = await readUpgradeState(db);
          expect(current.version).toEqual([[27]]);
          expect(current.ledger.map(row => row.migrationId)).toEqual([0, 1, 2]);
          expect(current.storage).toEqual(before);
          expect(
            await db.get(
              sql`SELECT encodedPayload FROM commands WHERE pushIndex = 3`,
            ),
          ).toEqual({
            encodedPayload: '{"authorId":"member","label":"Friday"}',
          });
          expect(
            await db.get(sql`SELECT pushPaused FROM nodeMetadata`),
          ).toEqual({ pushPaused: 1 });
          const fresh = await upgrade.initializeSchema(freshDb, {
            transaction: makeNodeSqlGate(freshDb, () => {}).transaction,
            create: true,
            verifyBinding: async () => {
              throw new Error('Expected fresh file');
            },
            initializeProducer: async () => {
              const [producer] = await db.select().from(aggregateNodeMetadata);
              await freshDb.insert(aggregateNodeMetadata).values(producer!);
            },
          });
          expect(fresh.created).toBe(true);
          expect(await freshDb.select().from(nodeMigrationLedger)).toEqual(
            current.ledger,
          );
          expect(
            await freshDb.values(sql`PRAGMA table_info(commands)`),
          ).toEqual(await db.values(sql`PRAGMA table_info(commands)`));
          await expect(
            paged.initializePagedStorage(false),
          ).rejects.toMatchObject({ code: 'node-storage-upgrade-newer' });
          expect(await readUpgradeState(db)).toEqual(current);
        });
      }),
  );

  it.effect.each([
    { destination: 'id', code: 'node-storage-upgrade-migration-failed' },
    {
      destination: 'wrongPayload',
      code: 'node-storage-upgrade-schema-mismatch',
    },
  ])(
    'retains only the committed prefix after a bad rename to $destination',
    ({ destination, code }) =>
      Effect.gen(function* () {
        const { db, accept } = yield* aggregateVersion25;
        yield* Effect.promise(async () => {
          const pending = await accept({
            ...aggregateInput,
            sessionIndex: 1,
          });
          const before = await readStorage(db);
          const options = retainedProducer(db, pending.nodeId);
          await expect(
            candidate(destination).initializeSchema(db, options),
          ).rejects.toMatchObject({ code });
          const intermediate = await readUpgradeState(db);
          expect(intermediate.version).toEqual([[26]]);
          expect(intermediate.ledger.map(row => row.migrationId)).toEqual([
            0, 1,
          ]);
          expect(intermediate.storage).toEqual(before);
          expect(await db.all(sql`PRAGMA table_info(commands)`)).toContainEqual(
            expect.objectContaining({ name: 'storedPayload' }),
          );
          await upgrade.initializeSchema(db, options);
          expect(await readStorage(db)).toEqual(before);
          expect(await db.values(sql`PRAGMA user_version`)).toEqual([[27]]);
        });
      }),
  );

  it.effect.each([
    {
      field: 'checksum',
      statement: sql`UPDATE applied_migrations SET definitionChecksum='changed' WHERE migrationId=1`,
    },
    {
      field: 'migrationId',
      statement: sql`UPDATE applied_migrations SET migrationId=3 WHERE migrationId=2`,
    },
    { field: 'stamp', statement: sql`PRAGMA user_version = 26` },
    { field: 'empty ledger', statement: sql`DELETE FROM applied_migrations` },
  ])(
    'refuses a rewritten migration history ($field) without changing storage',
    ({ statement }) =>
      Effect.gen(function* () {
        const { accept, db } = yield* aggregateVersion25;
        yield* Effect.promise(async () => {
          const pending = await accept({
            ...aggregateInput,
            sessionIndex: 1,
          });
          const options = retainedProducer(db, pending.nodeId);
          await upgrade.initializeSchema(db, options);
          await db.run(statement);
          const before = await readUpgradeState(db);
          await expect(
            upgrade.initializeSchema(db, options),
          ).rejects.toMatchObject({
            code: 'node-storage-upgrade-history-invalid',
          });
          expect(await readUpgradeState(db)).toEqual(before);
        });
      }),
  );

  it.effect(
    'refuses unstamped storage and leaves the old producer intact when a new store opens',
    () =>
      Effect.gen(function* () {
        const { accept, db } = yield* aggregateVersion25;
        const pending = yield* Effect.promise(() =>
          accept({ ...aggregateInput, sessionIndex: 1 }),
        );
        const before = yield* Effect.promise(async () => {
          const options = retainedProducer(db, pending.nodeId);
          await upgrade.initializeSchema(db, options);
          await db.run(sql`DROP TABLE applied_migrations`);
          const before = await readUpgradeState(db);
          await expect(
            upgrade.initializeSchema(db, options),
          ).rejects.toMatchObject({
            code: 'node-storage-upgrade-ledger-missing',
          });
          expect(await readUpgradeState(db)).toEqual(before);
          return before;
        });
        // A development replacement selects a separate empty store.
        const storage = yield* openTestDb({});
        const replacementDb = nodeDb(storage.db.$client);
        const replacement = yield* openAggregate(replacementDb);
        yield* Effect.promise(async () => {
          const { nodeId } = await replacement.initializePagedStorage();
          expect(nodeId).toMatch(/^node_.+/);
          expect(nodeId).not.toBe(pending.nodeId);
          expect(
            await replacementDb.values(sql`SELECT * FROM commands`),
          ).toEqual([]);
          expect(await readUpgradeState(db)).toEqual(before);
        });
      }),
  );
});

const gameRequest = {
  sessionName: gameSessionDefinition.sessionName,
  pattern: '/games/:aggregateId',
  path: '/games/standalone',
  claims: {
    identity: { userId: 'player' },
    aggregateId: 'standalone',
    identityBindings: {},
    projection: {},
  },
};
const draftRequest = {
  sessionName: 'draft',
  pattern: '/draft',
  path: '/draft',
  claims: {
    aggregateId: 'draft',
    identity: { userId: 'member' },
    projection: {},
    identityBindings: {},
  },
  resources: [Schema.encodeSync(counterV1.resourceJsonCodec)(baselineResource)],
};
const draftInput = {
  ...original,
  sessionId: 'sesn_corrupt' as const,
  aggregateName: 'draft',
  aggregateVersion: 1,
  aggregateId: 'draft',
  actorName: 'guest',
  sessionName: 'draft',
  claims: draftRequest.claims,
  payload: '{}',
  stagingOutcome: { result: null, completedAt: '2026-11-02T00:00:00.000Z' },
};
const resetWarning = expect.objectContaining({
  code: 'standalone-state-reset',
  message:
    'Your saved local document could not be restored and was reset to its initial state.',
});

function standaloneStorage(
  sessionDefinition: IAggregateSessionDefinition,
  path: string,
) {
  return Effect.gen(function* () {
    const sessionKey = yield* Effect.promise(() =>
      standaloneStorageKey(sessionDefinition, path),
    );
    const storage = yield* openTestDb({});
    const db = nodeDb(storage.db.$client);
    // Each owner has an independent lifetime over the same disposable SQLite file.
    const open = Effect.acquireRelease(
      Effect.sync(() =>
        makeStandaloneWorkerRuntime({
          sessionKey,
          execution: { sessionDefinition },
          ownership: Promise.resolve(),
          openMemory,
          openStorage: async () => ({ db, close: async () => {} }),
        }),
      ),
      runtime =>
        Effect.promise(async () => {
          await runtime.stop();
          await runtime.closeStorage();
        }),
    );
    return { db, open };
  });
}
const gameStorage = standaloneStorage(gameSessionDefinition, gameRequest.path);
const note = makeModel({
  definition: defineModel({ name: 'note', abbreviation: 'nte' }),
  version: 1,
  attributes: {
    counterId: modelRef({
      model: {
        name: counterV1.modelName,
        abbreviation: counterV1.abbreviation,
      },
      relation: 'counter',
      inverse: 'notes',
    }),
  },
  indexes: [],
});
const draftStorage = Effect.gen(function* () {
  const fault = { execution: false };
  const contract = makeContract({
    definition: defineAggregateContract('record'),
    version: 1,
    payload: {},
    result: Schema.Null,
    models: { counter: { model: counterV1, fields: ['amount'] } },
    operations: { increment: counterV1.operations.update },
    program: ({ db, operations }) =>
      Effect.gen(function* () {
        if (fault.execution) {
          return yield* Effect.die(
            makeZerospinError('node-command-input-missing'),
          );
        }
        const counter = yield* db.findFirst(counterV1);
        if (counter) {
          yield* operations.increment({
            resourceId: counter.id,
            attributes: { amount: counter.amount + 1 },
          });
        }
        return null;
      }),
  });

  const release = makeAggregate({
    definition: defineAggregate({ name: 'draft' }),
    version: 1,
    models: { note, counter: counterV1 },
    contracts: { record: contract },
    actors: {},
  });
  const definition = makeAggregateSessionDefinition<ISystem>()({
    identity: makeIdentity({ userId: primitives.text() }),
    systemName: 'standalone',
    aggregateName: release.name,
    aggregateVersion: release.version,
    actorName: 'guest',
    actorVersion: 1,
    sessionName: 'draft',
    models: release.models,
    contracts: release.contracts,
  });
  const storage = yield* standaloneStorage(definition, draftRequest.path);
  return { ...storage, fault };
});

const createGame = {
  ...original,
  sessionId: 'sesn_retained_final' as const,
  aggregateName: gameSessionDefinition.aggregateName,
  aggregateVersion: gameSessionDefinition.aggregateVersion,
  aggregateId: 'standalone',
  actorName: gameSessionDefinition.actorName,
  actorVersion: gameSessionDefinition.actorVersion,
  sessionName: gameSessionDefinition.sessionName,
  commandName: 'createGame',
  stagingOutcome: { result: null, completedAt: '2026-10-27T00:00:00.000Z' },
};

function openBrowserSession(
  attachment: IStandaloneSessionAttachment,
  runtime: ReturnType<typeof makeStandaloneWorkerRuntime>,
) {
  return Effect.gen(function* () {
    const drain = vi.fn(runtime.drainProgram);
    const api = new StandaloneBrowserSessionApi(
      attachment,
      drain,
      runtime.pushProgram,
      () => {},
    );
    const view = vi.fn(async (_delivery: IAggregateNodeDelivery) => {});
    const reset = vi.fn(async (_options?: { preservePending?: boolean }) => {});
    const sink = new RpcStub({ view, reset, failed: async () => {} });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        api[Symbol.dispose]();
        sink[Symbol.dispose]();
      }),
    );
    return { api, sink, view, reset, drain };
  });
}

describe('Standalone execution tables', () => {
  const child = {
    id: 'nte_one' as const,
    createdAt: baselineResource.createdAt,
    updatedAt: baselineResource.updatedAt,
    counterId: 'cnt_shared' as const,
  };
  const childSeed = Schema.encodeSync(note.resourceJsonCodec)({
    ...child,
    modelName: 'note',
    version: 1,
  });

  it.effect.each([
    { conflict: 'storage version', code: 'node-storage-reset-required' },
    {
      conflict: 'missing foreign key',
      code: 'node-storage-upgrade-schema-mismatch',
    },
  ])('reports $conflict without replacing the document', ({ conflict, code }) =>
    Effect.gen(function* () {
      const { db, open } = yield* draftStorage;
      const first = yield* open;
      const next = yield* open;
      const notice = vi.fn(async () => {});
      next.subscribeRecoveryNotices(notice);
      yield* Effect.promise(async () => {
        const { node } = await first.attach(draftRequest);
        await node.accept({ ...draftInput, sessionIndex: 1 });
        await first.stop();
        await first.closeStorage();
        if (conflict === 'storage version') {
          await db.run(sql`PRAGMA user_version = 23`);
        } else {
          const unbound = compileSqliteTableDefinition(note.drizzleSchema, {
            foreignKeys: false,
          });
          await db.run(sql`DROP TABLE note`);
          await db.run(sql.raw(unbound.createTable));
        }
        const before = await readUpgradeState(db);
        await expect(
          next.attach({ ...draftRequest, discardUnrestorable: true }),
        ).rejects.toMatchObject({ code });
        expect(await readUpgradeState(db)).toEqual(before);
        expect(notice).not.toHaveBeenCalled();
      });
    }),
  );

  it.effect('refuses an orphan retained in an otherwise valid schema', () =>
    Effect.gen(function* () {
      const { db, open } = yield* draftStorage;
      const first = yield* open;
      const next = yield* open;
      yield* Effect.promise(async () => {
        await first.attach({
          ...draftRequest,
          resources: [childSeed, ...draftRequest.resources],
        });
        await first.stop();
        await first.closeStorage();
        // Simulate corruption in the closed file, independent of tab replay.
        await db.run(sql`PRAGMA foreign_keys = OFF`);
        await db.run(sql`DELETE FROM counter`);
        const before = await db.values(sql`SELECT * FROM note`);
        await expect(next.attach(draftRequest)).rejects.toMatchObject({
          code: 'node-resource-invalid',
        });
        expect(await db.values(sql`SELECT * FROM note`)).toEqual(before);
        expect(await db.values(sql`SELECT * FROM counter`)).toEqual([]);
      });
    }),
  );

  it.effect('rolls back a cold reset with a dangling seed', () =>
    Effect.gen(function* () {
      const { db, open } = yield* draftStorage;
      const first = yield* open;
      const next = yield* open;
      yield* Effect.promise(async () => {
        const { node } = await first.attach(draftRequest);
        await node.accept({ ...draftInput, sessionIndex: 1 });
        await first.stop();
        await first.closeStorage();
        const before = await readUpgradeState(db);
        await expect(
          next.attach({ ...draftRequest, resources: [childSeed], reset: true }),
        ).rejects.toMatchObject({ code: 'node-persistence-failed' });
        expect(await readUpgradeState(db)).toEqual(before);
        expect(await db.select().from(note.drizzleSchema)).toEqual([]);
      });
    }),
  );

  it.effect(
    'enforces the durable foreign key across reopen without a tab',
    () =>
      Effect.gen(function* () {
        const { db, open } = yield* draftStorage;
        const first = yield* open;
        const next = yield* open;
        const row = yield* note.table.encodeRow(child);
        const conflict = {
          cause: { code: 19, message: 'FOREIGN KEY constraint failed' },
        };
        yield* Effect.promise(async () => {
          await first.attach({
            ...draftRequest,
            resources: [childSeed, ...draftRequest.resources],
          });
          expect(
            await db.all(sql`PRAGMA foreign_key_list("note")`),
          ).toMatchObject([{ table: 'counter', from: 'counterId', to: 'id' }]);
          await expect(
            db.delete(counterV1.drizzleSchema).run(),
          ).rejects.toMatchObject(conflict);
          await first.stop();
          await first.closeStorage();

          // Foreign key enforcement is connection-local. Simulate SQLite's
          // default on a fresh handle to the same file.
          await db.run(sql`PRAGMA foreign_keys = OFF`);
          await next.attach(draftRequest);
          const dangling = { ...row, id: 'nte_two', counterId: 'cnt_missing' };
          await expect(
            db.insert(note.drizzleSchema).values(dangling).run(),
          ).rejects.toMatchObject(conflict);
          expect(await db.select().from(note.drizzleSchema)).toEqual([row]);
          expect(await db.values(sql`SELECT id FROM counter`)).toEqual([
            ['cnt_shared'],
          ]);
        });
      }),
  );
});

describe('Standalone authoritative execution controls', () => {
  it.effect(
    'pages only the attaching identity’s original outcomes after reopening a shared document',
    () =>
      Effect.gen(function* () {
        const { open } = yield* gameStorage;
        const first = yield* open;
        const second = yield* open;
        const attachment = yield* Effect.promise(() =>
          first.attach(gameRequest),
        );
        const input = {
          ...createGame,
          claims: gameRequest.claims,
          payload: '{"id":"gam_original"}',
        };
        yield* Effect.promise(async () => {
          await attachment.node.accept({ ...input, sessionIndex: 1 });
          await attachment.node.accept({
            ...input,
            sessionIndex: 2,
            claims: { ...gameRequest.claims, identity: { userId: 'another' } },
          });
          await attachment.node.accept({ ...input, sessionIndex: 3 });
          const pending = await attachment.node.readSubmissions({
            expectedNodeId: attachment.boundNodeId,
            claims: gameRequest.claims,
            page: { limit: 2 },
          });
          expect(pending.map(command => command.outcome)).toEqual([null, null]);
        });
        yield* first.drainProgram();
        const originalPage = yield* Effect.promise(() =>
          attachment.node.readSubmissions({
            expectedNodeId: attachment.boundNodeId,
            claims: gameRequest.claims,
            page: { limit: 2 },
          }),
        );
        yield* Effect.promise(async () => {
          await first.stop();
          await first.closeStorage();
        });
        const reopened = yield* Effect.promise(() =>
          second.attach(gameRequest),
        );
        const { api } = yield* openBrowserSession(reopened, second);
        yield* Effect.promise(async () => {
          const latest = await api.readSubmissions({ limit: 1 });
          expect(latest).toMatchObject([
            {
              sessionIndex: 3,
              outcome: {
                _tag: 'Failure',
                finalizedAt: expect.any(Date),
                failure: { code: 'invalid-move' },
              },
            },
          ]);
          const older = await api.readSubmissions({
            limit: 1,
            beforePushIndex: 3,
          });
          expect(older).toMatchObject([
            {
              sessionIndex: 1,
              outcome: {
                _tag: 'Success',
                success: null,
                finalizedAt: expect.any(Date),
              },
            },
          ]);
          expect([...latest, ...older]).toEqual(originalPage);
          expect(older[0]).not.toHaveProperty('claims');
          expect(
            await api.readSubmissions({ limit: 1, beforePushIndex: 1 }),
          ).toEqual([]);
        });
      }),
  );

  it.effect('keeps pause on a cold reset of the same storage binding', () =>
    Effect.gen(function* () {
      const { open } = yield* gameStorage;
      const original = yield* open;
      const replacement = yield* open;
      yield* Effect.promise(async () => {
        const first = await original.attach(gameRequest);
        await first.node.setPushPaused(true);
        await original.stop();
        await original.closeStorage();
        const second = await replacement.attach({
          ...gameRequest,
          reset: true,
        });
        expect(second.boundNodeId).not.toBe(first.boundNodeId);
        expect((await second.node.readMetadata()).pushPaused).toBe(true);
      });
    }),
  );

  /*
   * 1. Pause with two pending commands and advance one manually.
   * 2. Reject a stale manual request and resume automatic execution.
   */
  it.effect(
    'retains paused originals and executes one manual command without unpausing',
    () =>
      Effect.gen(function* () {
        const { open } = yield* draftStorage;
        const runtime = yield* open;
        const { node } = yield* Effect.promise(() =>
          runtime.attach(draftRequest),
        );
        yield* Effect.promise(() => node.setPushPaused(true));
        yield* runtime.drainProgram();
        yield* Effect.promise(async () => {
          await node.accept({ ...draftInput, sessionIndex: 1 });
          await node.accept({ ...draftInput, sessionIndex: 2 });
        });
        const execution = {
          node,
          execute: (command, checkpoint) => {
            if (checkpoint.aggregateIndex === null) {
              throw new Error('Expected initialized checkpoint');
            }
            const aggregateIndex = checkpoint.aggregateIndex + 1;
            return Effect.succeed({
              id: command.id,
              commandName: command.commandName,
              aggregateIndex,
              dispositionChainHash: aggregateIndex
                .toString(16)
                .padStart(64, '0'),
              delta: { upserted: [], deleted: [] },
              failure: null,
            });
          },
        } satisfies Parameters<typeof executeStandaloneNext>[0];
        // 1 — The manual push must leave the automatic drain paused.
        const before = yield* Effect.promise(() => node.snapshot());
        expect(yield* executeStandaloneNext(execution)).toBe(false);
        expect(
          (yield* Effect.promise(() => node.snapshot())).metadata
            .aggregateIndex,
        ).toBe(0);
        expect(
          yield* executeStandaloneNext({
            ...execution,
            manual: true,
            expectedNodeId: before.metadata.nodeId,
          }),
        ).toBe(true);
        const manual = yield* Effect.promise(() => node.snapshot());
        expect(manual.metadata).toMatchObject({
          aggregateIndex: 1,
          pushPaused: true,
        });
        // 2 — The second command must still be available when the pause ends.
        const stale = yield* executeStandaloneNext({
          ...execution,
          manual: true,
          expectedNodeId: 'node_retired',
        }).pipe(Effect.exit);
        expect(
          Exit.isFailure(stale) && Cause.squash(stale.cause),
        ).toMatchObject({ code: 'standalone-capability-stale' });
        expect(yield* Effect.promise(() => node.snapshot())).toEqual(manual);
        yield* Effect.promise(() => node.setPushPaused(false));
        expect(yield* executeStandaloneNext(execution)).toBe(true);
        expect(yield* Effect.promise(() => node.snapshot())).toMatchObject({
          nodeIndex: 4,
          metadata: { aggregateIndex: 2 },
        });
      }),
  );

  /*
   * 1. Refuse the damaged checkpoint and interrupt the first authorized reset.
   * 2. Retry the replacement, then corrupt the new checkpoint.
   */
  it.effect(
    'discards an unreadable checkpoint only when opted in and only once per owner',
    () =>
      Effect.gen(function* () {
        const { db, open } = yield* draftStorage;
        const original = yield* open;
        const restored = yield* open;
        const failedReplacement = yield* open;
        yield* Effect.promise(async () => {
          // 1 — Neither failure may change storage or notify the caller.
          const before = await original.attach(draftRequest);
          await original.stop();
          await original.closeStorage();
          await db
            .update(aggregateNodeMetadata)
            .set({ dispositionChainHash: 'broken' });
          const damaged = await readStorage(db);
          const notice = vi.fn(async () => {});
          restored.subscribeRecoveryNotices(notice);
          await expect(restored.attach(draftRequest)).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          expect(notice).not.toHaveBeenCalled();
          expect(await readStorage(db)).toEqual(damaged);

          const request = { ...draftRequest, discardUnrestorable: true };
          failedReplacement.subscribeRecoveryNotices(notice);
          await db.run(
            sql`CREATE TEMP TRIGGER prevent_reset BEFORE DELETE ON nodeMetadata BEGIN SELECT RAISE(ABORT, 'replacement write failed'); END`,
          );
          await expect(failedReplacement.attach(request)).rejects.toMatchObject(
            { code: 'node-persistence-failed' },
          );
          expect(notice).not.toHaveBeenCalled();
          expect(await readStorage(db)).toEqual(damaged);
          await failedReplacement.stop();
          await failedReplacement.closeStorage();
          await db.run(sql`DROP TRIGGER prevent_reset`);

          // 2 — A successful replacement consumes this owner’s one reset.
          const recovered = await restored.attach(request);
          expect(recovered.boundNodeId).not.toBe(before.boundNodeId);
          expect(await recovered.node.snapshot()).toMatchObject({
            metadata: { aggregateIndex: 0 },
            resources: [baselineResource],
          });
          expect(notice).toHaveBeenCalledExactlyOnceWith(resetWarning);

          await db
            .update(aggregateNodeMetadata)
            .set({ dispositionChainHash: 'broken-again' });
          await expect(restored.attach(request)).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          expect(notice).toHaveBeenCalledOnce();
          expect(
            await db.get(sql`SELECT dispositionChainHash FROM nodeMetadata`),
          ).toEqual({ dispositionChainHash: 'broken-again' });
        });
      }),
  );

  it.effect(
    'refuses to execute a pending Standalone original with a stored id',
    () =>
      Effect.gen(function* () {
        const { db, open } = yield* draftStorage;
        const first = yield* open;
        const { node } = yield* Effect.promise(() =>
          first.attach(draftRequest),
        );
        yield* Effect.promise(() => node.setPushPaused(true));
        yield* first.drainProgram();
        yield* Effect.promise(async () => {
          await node.accept({ ...draftInput, sessionIndex: 1 });
          await db
            .update(aggregateNodeCommands)
            .set({ id: 'cmd_stored_on_standalone_original' });
          const before = await readStorage(db);
          const execute = vi.fn(async (): Promise<never> => {
            throw new Error('Malformed original');
          });
          await expect(
            node.executeNext(execute, { manual: true }),
          ).rejects.toMatchObject({ code: 'node-command-input-missing' });
          expect(execute).not.toHaveBeenCalled();
          expect(await readStorage(db)).toEqual(before);
        });
      }),
  );

  /*
   * 1. Damage a retained original after its final commits.
   * 2. Refuse restoration until the caller opts into a reset.
   */
  it.effect.each([
    {
      field: 'stored id',
      change: { id: 'cmd_stored_on_standalone_original' as const },
      code: 'node-command-input-missing',
    },
    {
      field: 'missing payload',
      change: { payload: null },
      code: 'node-command-input-missing',
    },
    {
      field: 'unknown contract',
      change: { commandName: 'unknown' },
      code: 'node-command-contract-mismatch',
    },
  ])(
    'permits opt-in recovery of a corrupt original ($field)',
    ({ change, code }) =>
      Effect.gen(function* () {
        const { db, open } = yield* draftStorage;
        const first = yield* open;
        const attachment = yield* Effect.promise(() =>
          first.attach(draftRequest),
        );
        yield* Effect.promise(() => attachment.node.setPushPaused(true));
        yield* first.drainProgram();
        yield* Effect.promise(() =>
          attachment.node.accept({ ...draftInput, sessionIndex: 1 }),
        );
        // 1 — Resolved originals remain retained and must still be audited.
        expect(yield* first.pushProgram(attachment.boundNodeId)).toEqual({
          status: 'pushed',
        });
        const restored = yield* open;
        yield* Effect.promise(async () => {
          await first.stop();
          await first.closeStorage();
          await db
            .update(aggregateNodeCommands)
            .set(change)
            .where(isNotNull(aggregateNodeCommands.pushIndex));
          const damaged = await readStorage(db);

          // 2 — The first open must preserve evidence and emit no warning.
          const notice = vi.fn(async () => {});
          restored.subscribeRecoveryNotices(notice);
          await expect(restored.attach(draftRequest)).rejects.toMatchObject({
            code,
          });
          expect(notice).not.toHaveBeenCalled();
          expect(await readStorage(db)).toEqual(damaged);
          const recovered = await restored.attach({
            ...draftRequest,
            discardUnrestorable: true,
          });
          expect(recovered.boundNodeId).not.toBe(attachment.boundNodeId);
          expect((await recovered.node.snapshot()).resources).toEqual([
            baselineResource,
          ]);
          expect(notice).toHaveBeenCalledExactlyOnceWith(resetWarning);
        });
      }),
  );

  it.effect.each([false, true])(
    'reopens paused originals without evaluating authored code (discardUnrestorable=%s)',
    discardUnrestorable =>
      Effect.gen(function* () {
        const { db, open, fault } = yield* draftStorage;
        const first = yield* open;
        const restored = yield* open;
        const attachment = yield* Effect.promise(() =>
          first.attach(draftRequest),
        );
        yield* Effect.promise(() => attachment.node.setPushPaused(true));
        yield* first.drainProgram();
        yield* Effect.promise(async () => {
          await attachment.node.accept({ ...draftInput, sessionIndex: 1 });
          await first.stop();
          await first.closeStorage();
          fault.execution = true;
          const before = await readStorage(db);
          const notice = vi.fn(async () => {});
          restored.subscribeRecoveryNotices(notice);
          const reopened = await restored.attach({
            ...draftRequest,
            discardUnrestorable,
          });
          expect(reopened.boundNodeId).toBe(attachment.boundNodeId);
          expect(await reopened.node.snapshot()).toMatchObject({
            pushIndex: 1,
            outcomeIndex: 0,
            resources: [baselineResource],
          });
          expect(notice).not.toHaveBeenCalled();
          expect(await readStorage(db)).toEqual(before);
        });
      }),
  );

  /*
   * 1. Keep a live Session subscribed with the original allocation.
   * 2. Refuse a damaged final until the caller opts into recovery.
   * 3. Clear pending commands on reset and subscribe to the replacement.
   */
  it.effect(
    'recovers a corrupt final before a warm attachment subscribes',
    () =>
      Effect.gen(function* () {
        const { db, open } = yield* gameStorage;
        const runtime = yield* open;
        const notice = vi.fn(async () => {});
        runtime.subscribeRecoveryNotices(notice);

        // 1 — The browser still holds coordinates after the final commits.
        const attachment = yield* Effect.promise(() =>
          runtime.attach(gameRequest),
        );
        yield* Effect.promise(() => attachment.node.setPushPaused(true));
        yield* runtime.drainProgram();
        const command = {
          ...createGame,
          sessionIndex: 1,
          claims: gameRequest.claims,
          payload: '{"id":"gam_attachment_a"}',
        };
        const retained = yield* Effect.promise(() =>
          attachment.node.accept(command),
        );
        expect(yield* runtime.pushProgram(attachment.boundNodeId)).toEqual({
          status: 'pushed',
        });
        const request = { ...gameRequest, discardUnrestorable: true };
        const healthy = yield* Effect.promise(() => runtime.attach(request));
        expect(healthy.boundNodeId).toBe(attachment.boundNodeId);
        expect(notice).not.toHaveBeenCalled();
        const live = yield* openBrowserSession(healthy, runtime);
        const { sessionId } = command;
        let pendingCommands = [{ ...command, ...retained }];
        live.reset.mockImplementation(async options => {
          if (options?.preservePending !== true) pendingCommands = [];
        });
        yield* Effect.promise(() =>
          live.api.subscribe({ sessionId, pendingCommands }, live.sink),
        );
        yield* runtime.drainProgram();

        // 2 — A failed attachment must leave both the journal and the live Session intact.
        yield* Effect.promise(async () => {
          await db
            .update(aggregateNodeCommands)
            .set({ exposedDelta: null })
            .where(isNotNull(aggregateNodeCommands.aggregateIndex));
          const damaged = await db.select().from(aggregateNodeCommands);
          await expect(runtime.attach(gameRequest)).rejects.toMatchObject({
            code: 'node-command-final-missing',
          });
          expect(await db.select().from(aggregateNodeCommands)).toEqual(
            damaged,
          );
          expect(notice).not.toHaveBeenCalled();
          expect(pendingCommands).toEqual([{ ...command, ...retained }]);
        });

        // 3 — Only a destructive reset invalidates the live Session's coordinates.
        const recovered = yield* Effect.promise(() => runtime.attach(request));
        expect(recovered.boundNodeId).not.toBe(attachment.boundNodeId);
        expect(notice).toHaveBeenCalledExactlyOnceWith(resetWarning);
        expect(pendingCommands).toEqual([]);
        const { api, sink, view } = yield* openBrowserSession(
          recovered,
          runtime,
        );
        yield* Effect.promise(() =>
          api.subscribe({ sessionId, pendingCommands }, sink),
        );
        expect(view.mock.calls[0]?.[0]).toMatchObject({
          _tag: 'Snapshot',
          metadata: { nodeId: recovered.boundNodeId },
          resources: [],
          commandCoverage: [],
        });
      }),
  );

  /*
   * 1. Commit a final and close the original storage owner.
   * 2. Refuse the damaged final on a cold open without discarding it.
   * 3. Opt into recovery and subscribe with a fresh Session.
   */
  it.effect(
    'recovers a corrupt final before a cold attachment subscribes',
    () =>
      Effect.gen(function* () {
        const { db, open } = yield* gameStorage;
        const first = yield* open;
        const notice = vi.fn(async () => {});
        first.subscribeRecoveryNotices(notice);

        // 1 — Opting into recovery must preserve a healthy producer.
        const attachment = yield* Effect.promise(() =>
          first.attach(gameRequest),
        );
        yield* Effect.promise(() => attachment.node.setPushPaused(true));
        yield* first.drainProgram();
        const command = {
          ...createGame,
          sessionIndex: 1,
          claims: gameRequest.claims,
          payload: '{"id":"gam_attachment_a"}',
        };
        yield* Effect.promise(() => attachment.node.accept(command));
        expect(yield* first.pushProgram(attachment.boundNodeId)).toEqual({
          status: 'pushed',
        });
        const request = { ...gameRequest, discardUnrestorable: true };
        const healthy = yield* Effect.promise(() => first.attach(request));
        expect(healthy.boundNodeId).toBe(attachment.boundNodeId);
        expect(notice).not.toHaveBeenCalled();
        yield* Effect.promise(() => first.stop());
        yield* Effect.promise(() => first.closeStorage());

        // 2 — The new owner must audit the journal before any browser subscribes.
        const restored = yield* open;
        restored.subscribeRecoveryNotices(notice);
        yield* Effect.promise(async () => {
          await db
            .update(aggregateNodeCommands)
            .set({ exposedDelta: null })
            .where(isNotNull(aggregateNodeCommands.aggregateIndex));
          const damaged = await db.select().from(aggregateNodeCommands);
          await expect(restored.attach(gameRequest)).rejects.toMatchObject({
            code: 'node-command-final-missing',
          });
          expect(await db.select().from(aggregateNodeCommands)).toEqual(
            damaged,
          );
          expect(notice).not.toHaveBeenCalled();
        });

        // 3 — A new page has no in-memory pending commands from the retired owner.
        const recovered = yield* Effect.promise(() => restored.attach(request));
        expect(recovered.boundNodeId).not.toBe(attachment.boundNodeId);
        expect(notice).toHaveBeenCalledExactlyOnceWith(resetWarning);
        const { api, sink, view } = yield* openBrowserSession(
          recovered,
          restored,
        );
        yield* Effect.promise(() =>
          api.subscribe(
            { sessionId: command.sessionId, pendingCommands: [] },
            sink,
          ),
        );
        expect(view.mock.calls[0]?.[0]).toMatchObject({
          _tag: 'Snapshot',
          metadata: { nodeId: recovered.boundNodeId },
          resources: [],
          commandCoverage: [],
        });
      }),
  );

  it.effect(
    'rechecks a shared document after fencing and preserves a concurrent repair',
    () =>
      Effect.gen(function* () {
        const { db, open } = yield* gameStorage;
        const runtime = yield* open;
        const request = { ...gameRequest, discardUnrestorable: true };
        const current = yield* Effect.promise(() => runtime.attach(request));
        const { api, sink, view, reset } = yield* openBrowserSession(
          current,
          runtime,
        );
        const notice = vi.fn(async () => {});
        runtime.subscribeRecoveryNotices(notice);
        const restoredView = Promise.withResolvers<void>();
        yield* Effect.promise(async () => {
          const { metadata } = await current.node.snapshot();
          reset.mockImplementation(async () => {
            await db
              .update(aggregateNodeMetadata)
              .set({ dispositionChainHash: metadata.dispositionChainHash });
          });
          view.mockImplementation(async () => {
            if (reset.mock.calls.length > 0) restoredView.resolve();
          });
          await api.subscribe({ sessionId: 'sesn_repair' }, sink);
          await db
            .update(aggregateNodeMetadata)
            .set({ dispositionChainHash: 'broken' });
          const repaired = await runtime.attach(request);
          expect(reset).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ preservePending: true }),
          );
          expect(repaired.boundNodeId).toBe(current.boundNodeId);
          expect(notice).not.toHaveBeenCalled();
          await restoredView.promise;
        });
        yield* runtime.drainProgram();
      }),
  );

  it.effect.each([
    { aggregateId: 'another-account' },
    { sessionKey: 'another-session' },
  ])(
    'never discards a damaged document with a conflicting binding %j',
    change =>
      Effect.gen(function* () {
        const { db, open } = yield* gameStorage;
        const runtime = yield* open;
        const request = { ...gameRequest, discardUnrestorable: true };
        const current = yield* Effect.promise(() => runtime.attach(request));
        const { api, sink, reset } = yield* openBrowserSession(
          current,
          runtime,
        );
        const notice = vi.fn(async () => {});
        runtime.subscribeRecoveryNotices(notice);
        yield* Effect.promise(() =>
          api.subscribe({ sessionId: 'sesn_repair' }, sink),
        );
        yield* runtime.drainProgram();
        yield* Effect.promise(async () => {
          await current.node.snapshot();
          await db
            .update(aggregateNodeMetadata)
            .set({ ...change, dispositionChainHash: 'broken' });
          const damaged = await db.select().from(aggregateNodeMetadata);
          await expect(runtime.attach(request)).rejects.toMatchObject({
            code: 'standalone-storage-identity-mismatch',
          });
          expect(reset).not.toHaveBeenCalled();
          expect(notice).not.toHaveBeenCalled();
          expect(await db.select().from(aggregateNodeMetadata)).toEqual(
            damaged,
          );
        });
      }),
  );

  it.effect.each([
    {
      field: 'Session name',
      change: { sessionName: 'other' },
      code: 'standalone-session-definition-missing',
      opens: 0,
    },
    {
      field: 'path',
      change: { path: '/games/other' },
      code: 'standalone-storage-identity-mismatch',
      opens: 0,
    },
    {
      field: 'storage key',
      change: {
        path: '/games/other',
        claims: { ...gameRequest.claims, aggregateId: 'other' },
      },
      code: 'standalone-storage-identity-mismatch',
      opens: 0,
    },
    {
      field: 'unavailable storage',
      change: {},
      code: 'node-storage-runtime-unavailable',
      opens: 1,
    },
  ])(
    'refuses $field at the correct storage boundary',
    ({ change, code, opens }) =>
      Effect.gen(function* () {
        const unavailable = vi.fn(async (): Promise<never> => {
          throw makeZerospinError('node-storage-runtime-unavailable');
        });
        const runtime = makeStandaloneWorkerRuntime({
          sessionKey: yield* Effect.promise(() =>
            standaloneStorageKey(gameSessionDefinition, gameRequest.path),
          ),
          execution: { sessionDefinition: gameSessionDefinition },
          ownership: Promise.resolve(),
          openMemory,
          openStorage: unavailable,
        });
        yield* Effect.promise(async () => {
          try {
            await expect(
              runtime.attach({
                ...gameRequest,
                ...change,
                discardUnrestorable: true,
              }),
            ).rejects.toMatchObject({ code });
            expect(unavailable).toHaveBeenCalledTimes(opens);
          } finally {
            await runtime.stop();
            await runtime.closeStorage();
          }
        });
      }),
  );

  /*
   * 1. Reattach every port and retire the first one.
   * 2. Trigger automatic recovery with a failing and a stalled recipient.
   * 3. Subscribe late and request an explicit reset.
   */
  it.effect(
    'notifies each live standalone port once across reattachment without waiting for recipients',
    () =>
      Effect.gen(function* () {
        const { db, open } = yield* gameStorage;
        const request = { ...gameRequest, discardUnrestorable: true };
        const runtime = yield* open;
        const notices = [
          vi.fn(async () => {}),
          vi.fn(async () => {}),
          vi.fn(async () => {
            throw new Error('notification handler failed');
          }),
          vi.fn(() => new Promise<void>(() => {})),
        ];
        const clients = notices.map(notice => ({
          notice,
          callback: new RpcStub(notice),
          api: new StandaloneSharedWorkerApi(
            runtime.attach,
            runtime.drainProgram,
            runtime.pushProgram,
            Promise.resolve(),
            runtime.subscribeRecoveryNotices,
          ),
        }));

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const client of clients) {
              client.api[Symbol.dispose]();
              client.callback[Symbol.dispose]();
            }
          }),
        );
        yield* Effect.promise(async () => {
          // 1 — A new attachment must replace the callback on that port.
          for (const { api, callback } of clients) {
            const retired = await api.attach(request, callback);
            retired.session[Symbol.dispose]();
            await api.attach(request, callback);
          }
          clients[0]!.api[Symbol.dispose]();
          clients[0]!.callback[Symbol.dispose]();
        });
        yield* runtime.drainProgram();
        yield* Effect.promise(async () => {
          // 2 — Neither recipient may block replacement or the other callbacks.
          const before = await runtime.attach(request);
          await before.node.snapshot();
          await db
            .update(aggregateNodeMetadata)
            .set({ dispositionChainHash: 'broken' });
          const replaced = await runtime.attach(request);
          expect(replaced.boundNodeId).not.toBe(before.boundNodeId);
          await expect
            .poll(() => notices.map(notice => notice.mock.calls.length))
            .toEqual([0, 1, 1, 1]);
          for (const client of clients.slice(1)) {
            expect(client.notice).toHaveBeenCalledExactlyOnceWith(resetWarning);
          }
          // 3 — Only automatic replacement publishes the warning.
          const late = vi.fn(async () => {});
          const unsubscribe = runtime.subscribeRecoveryNotices(late);
          await runtime.attach(request);
          await runtime.attach({ ...request, reset: true });
          unsubscribe();
          expect(late).not.toHaveBeenCalled();
          for (const client of clients.slice(1)) {
            expect(client.notice).toHaveBeenCalledOnce();
          }
        });
      }),
  );

  /*
   * 1. Recover an original with claims different from the current attachment.
   * 2. Execute it, then hold delivery of a second command's refusal.
   * 3. Reset before releasing delivery and retrying obsolete controls.
   */
  it.effect(
    'executes recovered claims and fences an outstanding refusal delivery across reset',
    () =>
      Effect.gen(function* () {
        const { db, open } = yield* gameStorage;
        const runtime = yield* open;
        const attachment = yield* Effect.promise(() =>
          runtime.attach(gameRequest),
        );
        const { api, sink, view, drain } = yield* openBrowserSession(
          attachment,
          runtime,
        );
        const subscriber = api.getStagedCommandSubscriber(
          attachment.boundNodeId,
        );
        const accept = vi.spyOn(attachment.node, 'accept');
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => accept.mockRestore()),
        );
        expect(
          yield* Effect.promise(() => subscriber.receive([])).pipe(
            Effect.flatMap(readRpcEnvelope),
          ),
        ).toBeUndefined();
        expect(accept).not.toHaveBeenCalled();
        expect(drain).not.toHaveBeenCalled();

        // 1 — The original reaches StandaloneAggregateNode before the recovery subscription.
        yield* Effect.promise(() => attachment.node.setPushPaused(true));
        const original = {
          ...createGame,
          sessionIndex: 1,
          sessionId: 'sesn_original_b' as const,
          claims: {
            ...gameRequest.claims,
            identity: { userId: 'other-player' },
          },
          payload: '{"id":"gam_original_b"}',
        };
        expect(
          yield* Effect.promise(() => subscriber.receive([original])).pipe(
            Effect.flatMap(readRpcEnvelope),
          ),
        ).toBeUndefined();
        const refusal = Promise.withResolvers<IAggregateNodeDelivery>();
        const releaseRefusal = Promise.withResolvers<void>();
        view.mockImplementation(async delivery => {
          if (delivery.metadata.aggregateIndex === 2) {
            refusal.resolve(delivery);
            await releaseRefusal.promise;
          }
        });
        yield* Effect.promise(() =>
          api.subscribe(
            { sessionId: 'sesn_recovery', pendingCommands: [original] },
            sink,
          ),
        );
        expect(view).toHaveBeenCalledWith(
          expect.objectContaining({
            _tag: 'Snapshot',
            commandCoverage: [
              expect.objectContaining({
                sessionId: original.sessionId,
                sessionIndex: 1,
                nodeId: attachment.boundNodeId,
                nodeIndex: 1,
                pushIndex: 1,
              }),
            ],
          }),
        );
        yield* runtime.drainProgram();
        yield* Effect.promise(async () => {
          const before = await db.select().from(aggregateNodeCommands);
          expect(before).toHaveLength(1);
          expect(
            readAggregateNodeCommand(
              before[0]!,
              attachment.boundNodeId,
              attachment.node.definition,
              true,
            ).claims,
          ).toEqual(original.claims);
          expect(await db.select().from(game.drizzleSchema)).toEqual([]);
          const invalid = await subscriber.receive([
            {
              ...original,
              sessionIndex: 2,
              claims: { ...original.claims, aggregateId: 'another-owner' },
            },
          ]);
          expect(invalid.result).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'node-command-identity-mismatch' },
          });
          expect(await db.select().from(aggregateNodeCommands)).toEqual(before);
          expect(await db.select().from(game.drizzleSchema)).toEqual([]);
        });

        // 2 — The recovered command and the current attachment keep independent identities.
        expect(yield* runtime.pushProgram(attachment.boundNodeId)).toEqual({
          status: 'pushed',
        });
        expect(
          yield* Effect.promise(() => db.select().from(game.drizzleSchema)),
        ).toMatchObject([{ id: 'gam_original_b', board: '.........' }]);
        const executed = yield* Effect.promise(() =>
          attachment.node.snapshot(),
        );
        expect(executed.metadata.aggregateIndex).toBe(1);
        expect(attachment.claims).toEqual(gameRequest.claims);
        yield* Effect.promise(() =>
          subscriber.receive([{ ...original, sessionIndex: 2 }]),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        expect(yield* runtime.pushProgram(attachment.boundNodeId)).toEqual({
          status: 'pushed',
        });
        yield* Effect.promise(async () => {
          expect(await refusal.promise).toMatchObject({
            _tag: 'Delta',
            delta: { upserted: [], deleted: [] },
            outcomeIndex: 2,
            commandCoverage: [
              {
                sessionIndex: 2,
                resolution: { failure: { code: 'invalid-move' } },
              },
            ],
          });
          const refused = await attachment.node.snapshot();
          expect(refused.resources).toEqual(executed.resources);

          // 3 — The old delivery completes only after the replacement owns the partition.
          const replacement = await runtime.attach({
            ...gameRequest,
            reset: true,
          });
          releaseRefusal.resolve();
          expect(replacement.boundNodeId).not.toBe(attachment.boundNodeId);
          await expect(
            api.setPushPaused({ pushPaused: false }),
          ).rejects.toMatchObject({ code: 'standalone-capability-stale' });
          await expect(api.pushNow()).rejects.toMatchObject({
            code: 'standalone-capability-stale',
          });
          expect((await replacement.node.readMetadata()).pushPaused).toBe(true);
        });
        accept.mockClear();
        drain.mockClear();
        expect(
          yield* Effect.promise(() => subscriber.receive([])).pipe(
            Effect.flatMap(readRpcEnvelope),
          ),
        ).toBeUndefined();
        expect(accept).not.toHaveBeenCalled();
        expect(drain).not.toHaveBeenCalled();
        const stale = yield* Effect.promise(() =>
          subscriber.receive([original]),
        );
        expect(stale.result).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'standalone-capability-stale' },
        });
        expect(drain).not.toHaveBeenCalled();
        expect(
          yield* Effect.promise(() => db.select().from(aggregateNodeCommands)),
        ).toEqual([]);
      }),
  );
});

const pagedAggregate = Effect.gen(function* () {
  const { db } = yield* openTestDb({});
  const node = yield* openAggregate(nodeDb(db.$client));
  const { nodeId } = yield* Effect.promise(() => node.initializePagedStorage());
  const checkpoint = {
    aggregateIndex: 150,
    dispositionChainHash: 'a'.repeat(64),
  };
  const attachment = {
    ...node.definition,
    identity: {
      ...aggregateIdentity,
      claims: { ...aggregateIdentity.claims, expiresAt: 1 },
    },
    nodeId,
    assertCurrent: vi.fn(),
    async readResourceChanges() {
      return {
        checkpoint,
        cursor: null,
        view: aggregateCheckpointView('b'.repeat(64), checkpoint),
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
      return { through: 150, resolutions: [], hasMore: false };
    },
  };
  return { node, attachment, checkpoint };
});

describe('Paged AggregateNode recovery', () => {
  it.effect(
    'upgrades the producer offline and keeps a single pending prediction',
    () =>
      Effect.gen(function* () {
        const { db, accept } = yield* aggregateVersion25;
        const input = { ...aggregateInput, sessionIndex: 1 };
        const retained = yield* Effect.promise(() => accept(input));
        const reopened = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          await reopened.initializePagedStorage(false);
          expect(await reopened.nextPush()).toMatchObject({
            ...retained,
            stagingOutcome: input.stagingOutcome,
          });
          expect(await reopened.snapshot()).toMatchObject({
            metadata: { nodeId: retained.nodeId, aggregateIndex: 0 },
            resources: [{ amount: 1 }],
            pushIndex: 1,
            outcomeIndex: 0,
          });
          expect(
            await db.values(
              sql`SELECT name FROM sqlite_master WHERE name = 'nodeReadTableBaseline'`,
            ),
          ).toEqual([]);
          expect(await db.values(sql`PRAGMA user_version`)).toEqual([[26]]);
        });
      }),
  );

  it.effect(
    'installs the last value through H with a lost admission reply and rebases the next edit once',
    () =>
      Effect.gen(function* () {
        const { db, accept } = yield* aggregateVersion25;
        const first = { ...aggregateInput, sessionIndex: 1 };
        const second = { ...aggregateInput, ...secondInput };
        const retained = yield* Effect.promise(() => accept(first));
        const retainedSecond = yield* Effect.promise(() => accept(second));
        const interruptedNode = yield* openAggregate(db);
        const reopened = yield* openAggregate(db);
        const offline = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          await interruptedNode.initializePagedStorage(false);
          await interruptedNode.authenticated(aggregateIdentity);
          const before = await interruptedNode.snapshot();
          const {
            claims,
            stagingOutcome,
            nodeIndex: _index,
            ...command
          } = { ...first, ...retained };
          const finalizedAt = new Date('2026-12-30T21:12:01.321Z');
          const resolution = {
            ...command,
            id: assignedA,
            identity: claims.identity,
            aggregateIndex: 101,
            dispositionChainHash: 'a'.repeat(64),
            outcome: { _tag: 'Success', success: 'returned A', finalizedAt },
          } as const;
          const row = {
            modelName: 'counter',
            resourceId: baselineResource.id,
            lastIndex: 100,
            deleted: false,
            resource: JSON.stringify({ ...baselineResource, amount: 4 }),
          } as const;
          const cursor = {
            modelName: row.modelName,
            resourceId: row.resourceId,
            lastIndex: 100,
            startedAtIndex: 100,
            binding: 'c'.repeat(64),
          };
          const checkpoint = {
            aggregateIndex: 101,
            dispositionChainHash: resolution.dispositionChainHash,
          };
          let interrupted = true;
          const attachment = {
            ...interruptedNode.definition,
            nodeId: retained.nodeId,
            assertCurrent: vi.fn(),
            async readResourceChanges(request: IAggregateResourceRequest) {
              if ('afterIndex' in request) {
                expect(request).toEqual({ afterIndex: null });
                return { rows: [row], cursor, checkpoint: null, view: null };
              }
              expect(request.cursor).toEqual(cursor);
              if (interrupted) throw new Error('interrupted before install');
              return {
                rows: [
                  {
                    ...row,
                    lastIndex: 101,
                    resource: JSON.stringify({
                      ...baselineResource,
                      amount: 5,
                    }),
                  },
                ],
                checkpoint,
                cursor: null,
                view: aggregateCheckpointView('d'.repeat(64), checkpoint),
              };
            },
            async readPushResolutions(request: {
              afterPushIndex: number;
              through: number;
            }) {
              expect(request).toEqual({ afterPushIndex: 0, through: 101 });
              return {
                through: 101,
                resolutions: [resolution],
                hasMore: false,
              };
            },
          };
          await expect(interruptedNode.reconcile(attachment)).rejects.toThrow(
            'interrupted before install',
          );
          expect(await interruptedNode.snapshot()).toEqual(before);
          await interruptedNode.close();
          await reopened.initializePagedStorage(false);
          expect(await reopened.snapshot()).toMatchObject({
            metadata: before.metadata,
            nodeIndex: before.nodeIndex,
            pushIndex: before.pushIndex,
            outcomeIndex: before.outcomeIndex,
            resources: before.resources,
          });
          expect(await reopened.nextPush()).toMatchObject({
            ...first,
            ...retained,
          });
          await reopened.authenticated(aggregateIdentity);
          interrupted = false;
          for (const changed of [
            { nodeId: 'node_other' },
            { sessionId: 'sesn_other' as const },
            { actorVersion: 2 },
            { identity: { memberId: 'other' } },
            { aggregateVersion: 2 },
            { payload: second.payload },
            { commandName: 'other' },
            { pushIndex: 2 },
          ]) {
            await expect(
              reopened.reconcile({
                ...attachment,
                async readPushResolutions() {
                  return {
                    through: 101,
                    resolutions: [{ ...resolution, ...changed }],
                    hasMore: false,
                  };
                },
              }),
            ).rejects.toMatchObject({ code: 'node-outcome-conflict' });
            expect(await reopened.snapshot()).toEqual(before);
          }
          await expect(
            reopened.reconcile({
              ...attachment,
              async readPushResolutions() {
                await reopened.clearAuthentication();
                return {
                  through: 101,
                  resolutions: [resolution],
                  hasMore: false,
                };
              },
            }),
          ).rejects.toMatchObject({
            code: 'node-authentication-identity-mismatch',
          });
          await reopened.authenticated(aggregateIdentity);
          expect(await reopened.snapshot()).toEqual(before);
          await expect(
            reopened.reconcile({
              ...attachment,
              async readResourceChanges(request: IAggregateResourceRequest) {
                const page = await attachment.readResourceChanges(request);
                if (page.cursor) return page;
                return {
                  ...page,
                  rows: [
                    {
                      ...row,
                      lastIndex: 101,
                      resource: JSON.stringify({
                        ...baselineResource,
                        amount: 'invalid',
                      }),
                    },
                  ],
                };
              },
            }),
          ).rejects.toMatchObject({ code: 'node-resource-invalid' });
          expect(await reopened.snapshot()).toEqual(before);
          expect(
            (await reopened.readSubmissions({ limit: 2 }))[1],
          ).toMatchObject({ id: null, outcome: null });
          await reopened.reconcile(attachment);
          expect(
            await reopened.snapshot({ pendingCommands: [first, second] }),
          ).toMatchObject({
            metadata: { ...checkpoint, admittedThroughPushIndex: 1 },
            pushIndex: 2,
            outcomeIndex: 1,
            resources: [{ amount: 6 }],
            commandCoverage: [
              {
                resolution: {
                  id: assignedA,
                  aggregateIndex: 101,
                  failure: null,
                },
              },
              { resolution: null },
            ],
          });
          const installed = await reopened.snapshot();
          const range = {
            from: { aggregateIndex: 100, dispositionChainHash: 'f'.repeat(64) },
            through: checkpoint,
            delta: { upserted: [], deleted: [] },
          };
          for (const conflict of [
            { ...resolution, id: assignedB },
            {
              ...resolution,
              outcome: { ...resolution.outcome, success: 'different' },
            },
            {
              ...resolution,
              outcome: { ...resolution.outcome, finalizedAt: new Date(0) },
            },
          ]) {
            await expect(
              reopened.receiveRange(attachment, {
                range,
                view: aggregateCheckpointView('d'.repeat(64), range.through),
                resolutions: [conflict],
              }),
            ).rejects.toMatchObject({ code: 'node-outcome-conflict' });
            expect(await reopened.snapshot()).toEqual(installed);
          }
          await reopened.close();
          await offline.initializePagedStorage(false);
          expect(await offline.snapshot()).toMatchObject({
            metadata: installed.metadata,
            nodeIndex: installed.nodeIndex,
            pushIndex: installed.pushIndex,
            outcomeIndex: installed.outcomeIndex,
            resources: [{ amount: 6 }],
          });
          expect(await offline.nextPush()).toMatchObject({
            ...second,
            ...retainedSecond,
          });
          expect(await offline.readSubmissions({ limit: 10 })).toMatchObject([
            { pushIndex: 2, outcome: null },
            {
              pushIndex: 1,
              outcome: resolution.outcome,
              stagingOutcome: {
                ...stagingOutcome,
                completedAt: new Date(stagingOutcome.completedAt),
              },
            },
          ]);
        });
      }),
  );

  it.effect(
    'uses the renewed expiry for paged and live reads and fences earlier attachments',
    () =>
      Effect.gen(function* () {
        const {
          node,
          attachment: previous,
          checkpoint: from,
        } = yield* pagedAggregate;
        yield* Effect.promise(async () => {
          const through = {
            aggregateIndex: 155,
            dispositionChainHash: 'b'.repeat(64),
          };
          const renewed = {
            ...previous,
            identity: {
              ...aggregateIdentity,
              claims: { ...aggregateIdentity.claims, expiresAt: 2 },
            },
          };
          await node.authenticated(previous.identity);
          await node.authenticated(renewed.identity);
          await node.reconcile(renewed);
          const before = await node.snapshot();
          const frame = {
            range: { from, through, delta: { upserted: [], deleted: [] } },
            resolutions: [],
            view: aggregateCheckpointView('b'.repeat(64), through),
          };
          await expect(
            node.receiveRange(previous, frame),
          ).rejects.toMatchObject({
            code: 'node-authentication-identity-mismatch',
          });
          await expect(
            node.reconcile({
              ...renewed,
              async readResourceChanges() {
                await node.authenticated(renewed.identity);
                return renewed.readResourceChanges();
              },
            }),
          ).rejects.toMatchObject({
            code: 'node-authentication-identity-mismatch',
          });
          expect(await node.snapshot()).toEqual(before);
          await node.receiveRange(renewed, frame);
          expect((await node.snapshot()).metadata).toMatchObject(through);
        });
      }),
  );

  it.effect(
    'checks covered and overlapping range endpoints against retained outcomes',
    () =>
      Effect.gen(function* () {
        const { node, attachment, checkpoint } = yield* pagedAggregate;
        yield* Effect.promise(async () => {
          await node.authenticated(attachment.identity);
          await node.reconcile(attachment);
          const first = { ...aggregateInput, sessionIndex: 1 };
          const second = { ...aggregateInput, ...secondInput };
          const {
            claims,
            stagingOutcome: _staged,
            nodeIndex: _index,
            ...command
          } = { ...first, ...(await node.accept(first)) };
          const retained = await node.accept(second);
          const from = {
            aggregateIndex: 125,
            dispositionChainHash: 'c'.repeat(64),
          };
          const through = {
            aggregateIndex: 140,
            dispositionChainHash: 'd'.repeat(64),
          };
          const delta = { upserted: [], deleted: [] };
          const proof = {
            ...command,
            id: assignedA,
            identity: claims.identity,
            ...from,
            outcome: {
              _tag: 'Success',
              success: 'A',
              finalizedAt: new Date(1),
            },
          } as const;
          const frame = {
            range: { from, through, delta },
            view: aggregateCheckpointView('b'.repeat(64), through),
            resolutions: [proof],
          };
          await node.receiveRange(attachment, frame);
          const before = await node.snapshot();
          const next = {
            ...proof,
            id: assignedB,
            sessionIndex: second.sessionIndex,
            payload: second.payload,
            pushIndex: retained.pushIndex,
            aggregateIndex: 133,
            dispositionChainHash: 'f'.repeat(64),
          };
          const conflict = { ...from, dispositionChainHash: '0'.repeat(64) };
          for (const [range, resolutions] of [
            [{ from: conflict, through, delta }, [next]],
            [
              {
                from: { ...from, aggregateIndex: 100 },
                through: conflict,
                delta,
              },
              [],
            ],
          ] as const) {
            await expect(
              node.receiveRange(attachment, {
                ...frame,
                range,
                view: aggregateCheckpointView('b'.repeat(64), range.through),
                resolutions,
              }),
            ).rejects.toMatchObject({ code: 'node-outcome-conflict' });
            expect(await node.snapshot()).toEqual(before);
          }
          const newer = {
            aggregateIndex: 151,
            dispositionChainHash: '9'.repeat(64),
          };
          for (const { range, resolutions, liveResolutions = [], code } of [
            {
              range: { from, through: newer, delta },
              resolutions: [next],
              liveResolutions: [
                { ...next, outcome: { ...next.outcome, success: 'different' } },
              ],
              code: 'node-outcome-conflict',
            },
            {
              range: { from, through: newer, delta },
              resolutions: [],
              liveResolutions: [{ ...next, identity: { memberId: 'other' } }],
              code: 'node-outcome-conflict',
            },
            {
              range: { from, through: newer, delta },
              resolutions: [],
              liveResolutions: [{ ...next, aggregateIndex: 152 }],
              code: 'node-outcome-conflict',
            },
            {
              range: { from, through: newer, delta },
              view: aggregateCheckpointView('b'.repeat(64), newer),
              resolutions: [],
              liveResolutions: [
                { ...next, aggregateIndex: newer.aggregateIndex },
              ],
              code: 'node-outcome-conflict',
            },
            {
              range: { from, through: newer, delta },
              view: aggregateCheckpointView('b'.repeat(64), newer),
              resolutions: [],
              liveResolutions: [next, proof],
              code: 'node-outcome-conflict',
            },
            {
              range: { from: conflict, through: newer, delta },
              resolutions: [],
              code: 'node-outcome-conflict',
            },
            {
              range: {
                from,
                through: { ...newer, dispositionChainHash: '0'.repeat(64) },
                delta,
              },
              resolutions: [],
              code: 'node-execution-checkpoint-invalid',
            },
            {
              range: {
                from: {
                  aggregateIndex: 133,
                  dispositionChainHash: '0'.repeat(64),
                },
                through: newer,
                delta,
              },
              resolutions: [next],
              code: 'node-outcome-conflict',
            },
          ]) {
            await expect(
              node.receiveRange(
                {
                  ...attachment,
                  async readResourceChanges() {
                    return {
                      checkpoint: newer,
                      cursor: null,
                      view: aggregateCheckpointView('b'.repeat(64), newer),
                      rows: [],
                    };
                  },
                  async readPushResolutions({ through }) {
                    return { through, resolutions, hasMore: false };
                  },
                },
                {
                  ...frame,
                  range,
                  view: aggregateCheckpointView('b'.repeat(64), range.through),
                  resolutions: liveResolutions,
                },
              ),
            ).rejects.toMatchObject({ code });
            expect(await node.snapshot()).toEqual(before);
          }
          await node.receiveRange(
            {
              ...attachment,
              async readResourceChanges() {
                return {
                  checkpoint,
                  cursor: null,
                  view: aggregateCheckpointView('b'.repeat(64), checkpoint),
                  rows: [],
                };
              },
            },
            {
              ...frame,
              range: { from, through: newer, delta },
              view: aggregateCheckpointView('b'.repeat(64), newer),
              resolutions: [{ ...next, ...newer }],
            },
          );
          expect(await node.snapshot()).toEqual(before);
          await node.receiveRange(attachment, {
            ...frame,
            resolutions: [next],
          });
          expect(await node.snapshot()).toMatchObject({
            metadata: checkpoint,
            outcomeIndex: 2,
          });
        });
      }),
  );

  it.effect(
    'discards a net range across a gap or overlap and rejects conflicting checkpoint hashes',
    () =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb({});
        const node = yield* openAggregate(nodeDb(db.$client));
        const { nodeId } = yield* Effect.promise(() =>
          node.initializePagedStorage(),
        );
        const start = {
          aggregateIndex: 100,
          dispositionChainHash: '1'.repeat(64),
        };
        const middle = {
          aggregateIndex: 130,
          dispositionChainHash: '2'.repeat(64),
        };
        const end = {
          aggregateIndex: 150,
          dispositionChainHash: '3'.repeat(64),
        };
        const read = vi
          .fn()
          .mockResolvedValueOnce({
            checkpoint: start,
            view: aggregateCheckpointView('a'.repeat(64), start),
            cursor: null,
            rows: [
              {
                modelName: 'counter',
                resourceId: baselineResource.id,
                lastIndex: 100,
                deleted: false,
                resource: JSON.stringify(baselineResource),
              },
            ],
          })
          .mockResolvedValueOnce({
            checkpoint: middle,
            view: aggregateCheckpointView('a'.repeat(64), middle),
            cursor: null,
            rows: [
              {
                modelName: 'counter',
                resourceId: baselineResource.id,
                lastIndex: 120,
                deleted: false,
                resource: JSON.stringify({ ...baselineResource, amount: 2 }),
              },
            ],
          })
          .mockResolvedValueOnce({
            checkpoint: end,
            view: aggregateCheckpointView('a'.repeat(64), end),
            cursor: null,
            rows: [
              {
                modelName: 'counter',
                resourceId: baselineResource.id,
                lastIndex: 145,
                deleted: false,
                resource: JSON.stringify(baselineResource),
              },
            ],
          });
        const attachment = {
          ...node.definition,
          nodeId,
          assertCurrent: vi.fn(),
          readResourceChanges: read,
          async readPushResolutions({ through }: { through: number }) {
            return { through, resolutions: [], hasMore: false };
          },
        };
        const range = {
          from: start,
          through: end,
          delta: { upserted: [], deleted: [] },
        };
        const patch = {
          range,
          view: aggregateCheckpointView('a'.repeat(64), end),
          resolutions: [],
        };
        const deliveries: IAggregateNodeDelivery[] = [];
        const sessionId = 'sesn_observer' as const;
        const lease = yield* Effect.promise(async () => {
          await node.authenticated(attachment.identity);
          await node.reconcile(attachment);
          return node.subscribe({
            sessionId,
            requests: () => [],
            async view(delivery) {
              deliveries.push(delivery);
            },
          });
        });
        yield* Effect.promise(async () => {
          const before = await node.snapshot();
          await expect(
            node.receiveRange(attachment, {
              ...patch,
              range: {
                ...range,
                from: { ...start, dispositionChainHash: '0'.repeat(64) },
              },
            }),
          ).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          expect(await node.snapshot()).toEqual(before);
          await expect(
            node.receiveRange(attachment, {
              ...patch,
              view: aggregateCheckpointView('f'.repeat(64), end),
            }),
          ).rejects.toMatchObject({ code: 'node-resource-view-mismatch' });
          expect(await node.snapshot()).toEqual(before);
          await node.receiveRange(attachment, {
            ...patch,
            range: { ...range, from: { ...start, aggregateIndex: 120 } },
          });
          expect(read).toHaveBeenLastCalledWith({
            afterIndex: 100,
            dispositionChainHash: start.dispositionChainHash,
            view: aggregateCheckpointView('a'.repeat(64), start),
          });
          expect((await node.snapshot()).resources).toMatchObject([
            { amount: 2 },
          ]);
          await node.receiveRange(attachment, patch);
          expect(read).toHaveBeenLastCalledWith({
            afterIndex: 130,
            dispositionChainHash: middle.dispositionChainHash,
            view: aggregateCheckpointView('a'.repeat(64), middle),
          });
          const installed = await node.snapshot();
          expect(installed).toMatchObject({
            metadata: end,
            resources: [{ amount: 0 }],
          });
          await expect(
            node.receiveRange(attachment, {
              ...patch,
              range: {
                ...range,
                through: { ...end, dispositionChainHash: '0'.repeat(64) },
              },
            }),
          ).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          expect(await node.snapshot()).toEqual(installed);
          expect(read).toHaveBeenCalledTimes(3);
          const newer = {
            aggregateIndex: 151,
            dispositionChainHash: '4'.repeat(64),
          };
          await expect(
            node.reconcile({
              ...attachment,
              async readResourceChanges() {
                await node.receiveRange(attachment, {
                  ...patch,
                  view: aggregateCheckpointView('a'.repeat(64), newer),
                  range: { ...range, from: end, through: newer },
                });
                return {
                  checkpoint: end,
                  view: aggregateCheckpointView('a'.repeat(64), end),
                  cursor: null,
                  rows: [],
                };
              },
            }),
          ).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          expect((await node.snapshot()).metadata).toMatchObject(newer);
        });
        lease.detach();
        const replica = yield* openReplica(
          models,
          aggregateSessionRepoDbConfig.tables,
        );
        expect(deliveries).toHaveLength(4);
        let installed: Parameters<
          typeof installAggregateNodeView
        >[0]['installed'];
        for (const [index, [aggregateIndex, amount]] of [
          [100, 0],
          [130, 2],
          [150, 0],
          [151, 0],
        ].entries()) {
          const result = yield* installAggregateNodeView({
            db: replica,
            definition: aggregate,
            sessionId,
            delivery: deliveries[index]!,
            installed,
          });
          if (result === 'gap') throw new Error('Unexpected Session gap');
          expect(result.aggregateIndex).toBe(aggregateIndex);
          expect(
            replica.select().from(counterV1.drizzleSchema).all(),
          ).toMatchObject([{ amount }]);
          installed = result;
        }
      }),
  );

  it.effect.each([
    {
      aggregateIndex: -1,
      dispositionChainHash: '1'.repeat(64),
      through: 1,
      code: 'node-resource-page-invalid',
    },
    {
      aggregateIndex: 1.5,
      dispositionChainHash: '1'.repeat(64),
      through: 1,
      code: 'node-resource-page-invalid',
    },
    {
      aggregateIndex: 1,
      dispositionChainHash: 'damaged',
      through: 1,
      code: 'node-resource-page-invalid',
    },
    {
      aggregateIndex: 1,
      dispositionChainHash: '1'.repeat(64),
      through: -1,
      code: 'node-outcome-conflict',
    },
    {
      aggregateIndex: 1,
      dispositionChainHash: '1'.repeat(64),
      through: 0.5,
      code: 'node-outcome-conflict',
    },
    {
      aggregateIndex: 1,
      dispositionChainHash: '1'.repeat(64),
      through: 2,
      code: 'node-outcome-conflict',
    },
  ])('refuses an invalid Aggregate repair checkpoint %j', row =>
    Effect.gen(function* () {
      const storage = yield* openTestDb({});
      const db = nodeDb(storage.db.$client);
      const node = yield* openAggregate(db);
      yield* Effect.promise(async () => {
        const bound = await seedPagedAggregateNode(node, baseline.resources);
        await node.accept({ ...aggregateInput, sessionIndex: 1 });
        await node.requireFreshConfirmedView(() => true);
        const before = await readUpgradeState(db);
        const { aggregateIndex, dispositionChainHash } = row;
        const checkpoint = { aggregateIndex, dispositionChainHash };
        await expect(
          node.reconcile({
            ...bound,
            async readResourceChanges() {
              return {
                checkpoint,
                view: aggregateCheckpointView(fixtureView, checkpoint),
                cursor: null,
                rows: [],
              };
            },
            async readPushResolutions() {
              return { through: row.through, hasMore: false, resolutions: [] };
            },
          }),
        ).rejects.toMatchObject({ code: row.code });
        expect(await readUpgradeState(db)).toEqual(before);
      });
    }),
  );

  it.effect(
    'refuses a fresh view that claims a push with no retained original',
    () =>
      Effect.gen(function* () {
        const storage = yield* openTestDb({});
        const db = nodeDb(storage.db.$client);
        const node = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          const bound = await seedPagedAggregateNode(node, baseline.resources);
          const checkpoint = {
            aggregateIndex: 1,
            dispositionChainHash: '1'.repeat(64),
          };
          const {
            claims,
            stagingOutcome: _staging,
            nodeIndex: _nodeIndex,
            ...command
          } = aggregateInput;
          await node.requireFreshConfirmedView(() => true);
          const before = await readUpgradeState(db);
          await expect(
            node.reconcile({
              ...bound,
              async readResourceChanges() {
                return {
                  checkpoint,
                  view: aggregateCheckpointView(fixtureView, checkpoint),
                  cursor: null,
                  rows: [],
                };
              },
              async readPushResolutions() {
                return {
                  through: 1,
                  hasMore: false,
                  resolutions: [
                    {
                      ...command,
                      ...checkpoint,
                      id: assignedA,
                      nodeId: bound.nodeId,
                      sessionIndex: 1,
                      pushIndex: 1,
                      identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                        claims.identity,
                      ),
                      outcome: {
                        _tag: 'Success',
                        success: 'missing original',
                        finalizedAt: new Date(1),
                      },
                    },
                  ],
                };
              },
            }),
          ).rejects.toMatchObject({ code: 'node-outcome-conflict' });
          expect(await readUpgradeState(db)).toEqual(before);
        });
      }),
  );

  it.effect(
    'repairs a corrupted confirmed hash without rewriting original outcomes or pending pushes',
    () =>
      Effect.gen(function* () {
        const storage = yield* openTestDb({});
        const db = nodeDb(storage.db.$client);
        const node = yield* openAggregate(db);
        const from = {
          aggregateIndex: 0,
          dispositionChainHash: '0'.repeat(64),
        };
        const through = {
          aggregateIndex: 1,
          dispositionChainHash: '1'.repeat(64),
        };
        const first = { ...aggregateInput, sessionIndex: 1 };
        const second = { ...aggregateInput, ...secondInput };
        const outcome = {
          _tag: 'Success',
          success: 'first result',
          finalizedAt: new Date(13),
        } as const;
        const before = yield* Effect.promise(async () => {
          const attachment = await seedPagedAggregateNode(
            node,
            baseline.resources,
          );
          const allocation = await node.accept(first);
          const pending = await node.accept(second);
          const {
            claims,
            stagingOutcome: _staging,
            nodeIndex: _nodeIndex,
            ...original
          } = first;
          await node.receiveRange(attachment, {
            range: { from, through, delta: { upserted: [], deleted: [] } },
            view: aggregateCheckpointView(fixtureView, through),
            resolutions: [
              {
                ...original,
                ...through,
                id: assignedA,
                nodeId: allocation.nodeId,
                pushIndex: allocation.pushIndex,
                identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                  claims.identity,
                ),
                outcome,
              },
            ],
          });
          await node.setPushPaused(true);
          const commands = await db.values(
            sql`SELECT * FROM commands ORDER BY pushIndex`,
          );
          await db
            .update(aggregateNodeMetadata)
            .set({ dispositionChainHash: 'damaged' });
          const damaged = await readUpgradeState(db);
          const claim = vi.fn(() => true);
          node.setConnectedRecoveryHandler(claim);
          await expect(node.snapshot()).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          expect(claim).toHaveBeenCalledOnce();
          await expect(node.accept(first)).rejects.toMatchObject({
            code: 'node-staging-blocked',
          });
          expect(await node.readConnectedRecoveryIdentity()).toBe(
            allocation.nodeId,
          );
          const release = await node.prepareReset(undefined, true);
          await node.requireFreshConfirmedView(() => true);
          expect(await node.synchronizationProgress()).toMatchObject({
            metadata: {
              nodeId: allocation.nodeId,
              aggregateIndex: null,
              pushPaused: true,
            },
            outcomeIndex: 1,
            pushIndex: 2,
          });
          expect(await readUpgradeState(db)).toEqual(damaged);
          await release();
          await node.close();
          return { attachment, allocation, pending, damaged, commands };
        });

        const reopened = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          expect(await reopened.initializePagedStorage(false)).toMatchObject({
            needsSnapshot: true,
            nodeId: before.allocation.nodeId,
          });
          expect(await readUpgradeState(db)).toEqual(before.damaged);
          await reopened.authenticated(reopened.definition.identity);
          let allowedCheckpoint = from;
          const attachment = {
            ...before.attachment,
            async readResourceChanges(request: unknown) {
              expect(request).toEqual({ afterIndex: null });
              return {
                checkpoint: allowedCheckpoint,
                view: aggregateCheckpointView(fixtureView, allowedCheckpoint),
                cursor: null,
                rows: [
                  {
                    modelName: 'counter',
                    resourceId: baselineResource.id,
                    lastIndex: allowedCheckpoint.aggregateIndex,
                    deleted: false as const,
                    resource: JSON.stringify({
                      ...baselineResource,
                      amount: 2,
                    }),
                  },
                ],
              };
            },
            async readPushResolutions(request: {
              afterPushIndex: number;
              through: number;
            }) {
              expect(request.afterPushIndex).toBe(1);
              return {
                resolutions: [],
                through: request.through,
                hasMore: false,
              };
            },
          };
          await expect(reopened.reconcile(attachment)).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          allowedCheckpoint = {
            ...through,
            dispositionChainHash: '2'.repeat(64),
          };
          await expect(reopened.reconcile(attachment)).rejects.toMatchObject({
            code: 'node-outcome-conflict',
          });
          expect(await readUpgradeState(db)).toEqual(before.damaged);
          allowedCheckpoint = through;
          await reopened.reconcile(attachment);
          await reopened.receiveRange(attachment, {
            range: {
              from,
              through,
              delta: {
                upserted: [{ ...baselineResource, amount: 999 }],
                deleted: [],
              },
            },
            view: aggregateCheckpointView(fixtureView, through),
            resolutions: [],
          });
          expect(
            await db.values(sql`SELECT * FROM commands ORDER BY pushIndex`),
          ).toEqual(before.commands);
          expect(await reopened.accept(second)).toEqual(before.pending);
          expect(
            await reopened.snapshot({ authoritative: true }),
          ).toMatchObject({
            metadata: {
              ...through,
              nodeId: before.allocation.nodeId,
              pushPaused: true,
            },
            outcomeIndex: 1,
            pushIndex: 2,
            resources: [{ amount: 2 }],
          });
          expect(await reopened.readSubmissions({ limit: 2 })).toMatchObject([
            { pushIndex: 2, outcome: null },
            { pushIndex: 1, outcome },
          ]);
          expect(
            (await reopened.accept({ ...first, sessionIndex: 3 })).pushIndex,
          ).toBe(3);
          expect(await reopened.nextPush()).toBeNull();
        });
      }),
  );

  it.effect(
    'rolls back an interrupted v25 upgrade and refuses a matched final without execution time',
    () =>
      Effect.gen(function* () {
        const { db: opened } = yield* openTestDb({});
        const client = opened.$client;
        const db = nodeDb(client);
        const gate = makeNodeSqlGate(db, error => {
          throw error;
        });
        const definition = { identity: aggregateIdentity, lock: aggregateLock };
        const command = { ...aggregateInput, sessionIndex: 1 };
        const retain = () =>
          acceptAggregateOriginalTx({
            db,
            nodeTables: aggregateNodeTables,
            command,
            definition,
            release: aggregate.contracts.record,
            blockedWork: () => false,
          });
        const retained = yield* Effect.promise(async () => {
          await seedAggregateNodeVersion25({
            db,
            definition,
            session: aggregate,
            baseline: { ...baseline, aggregateIndex: 0 },
          });
          return gate.transaction(async () => (await retain()).original);
        });
        const before = yield* Effect.promise(() => readUpgradeState(db));
        const interrupted = yield* openAggregate(
          nodeDb(client, query => {
            if (query.includes('PRAGMA user_version = 26')) {
              throw new Error('interrupted before commit');
            }
          }),
        );
        yield* Effect.promise(async () => {
          await expect(
            interrupted.initializePagedStorage(false),
          ).rejects.toMatchObject({ code: 'node-storage-upgrade-invalid' });
          await interrupted.close();
          expect(await readUpgradeState(db)).toEqual(before);
        });
        yield* Effect.promise(() =>
          gate.transaction(async () => {
            expect(await retain()).toEqual({
              original: retained,
              appended: false,
            });
            // Simulate the v25 selected final, which lacks a complete original outcome.
            await db
              .update(aggregateNodeCommands)
              .set({ id: success.id })
              .where(sql`${aggregateNodeCommands.pushIndex} = 1`);
            await db.insert(aggregateNodeCommands).values({
              nodeIndex: 2,
              id: success.id,
              commandName: success.commandName,
              aggregateIndex: 1,
              dispositionChainHash: success.dispositionChainHash,
              exposedDelta: Schema.encodeSync(ActorDeltaSchema)(success.delta),
            });
            await db.update(aggregateNodeMetadata).set({
              admittedThroughPushIndex: 1,
              aggregateIndex: 1,
              dispositionChainHash: success.dispositionChainHash,
            });
          }),
        );
        const candidate = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          const withFinal = await readUpgradeState(db);
          await expect(
            candidate.initializePagedStorage(false),
          ).rejects.toMatchObject({
            code: 'node-storage-upgrade-original-outcome-required',
          });
          expect(await readUpgradeState(db)).toEqual(withFinal);
        });
      }),
  );

  it.effect(
    'pages back past 100 submissions offline, retries a fresh refresh and never discards a refusal',
    () =>
      Effect.gen(function* () {
        const storage = yield* openTestDb({});
        const db = nodeDb(storage.db.$client);
        const node = yield* openAggregate(db);
        const { nodeId } = yield* Effect.promise(() =>
          node.initializePagedStorage(),
        );
        const checkpoint = {
          aggregateIndex: 0,
          dispositionChainHash: baseline.dispositionChainHash,
        };
        const first = { ...aggregateInput, sessionIndex: 1 };
        const finalizedAt = new Date('2026-12-31T01:02:03.004Z');
        const firstResult = {
          _tag: 'Success',
          success: 'published A',
          finalizedAt,
        } as const;
        const empty = { upserted: [], deleted: [] };
        const fresh = {
          ...node.definition,
          nodeId,
          assertCurrent: vi.fn(),
          async readResourceChanges(request: unknown) {
            expect(request).toEqual({ afterIndex: null });
            return {
              checkpoint,
              cursor: null,
              view: aggregateCheckpointView('e'.repeat(64), checkpoint),
              rows: [
                {
                  modelName: 'counter',
                  resourceId: baselineResource.id,
                  lastIndex: 0,
                  deleted: false as const,
                  resource: JSON.stringify(baselineResource),
                },
              ],
            };
          },
          async readPushResolutions({
            afterPushIndex,
            through,
          }: {
            afterPushIndex: number;
            through: number;
          }) {
            expect(afterPushIndex).toBe(through);
            return { resolutions: [], through, hasMore: false };
          },
        };
        const resolved = yield* Effect.promise(async () => {
          await node.authenticated(node.definition.identity);
          await node.reconcile(fresh);
          const proofs = [];
          for (let sessionIndex = 1; sessionIndex <= 103; sessionIndex++) {
            const input = { ...first, sessionIndex };
            const allocation = await node.accept(input);
            if (sessionIndex > 101) continue;
            const {
              claims,
              nodeIndex: _index,
              stagingOutcome: _staged,
              ...command
            } = { ...input, ...allocation };
            proofs.push({
              ...command,
              id: `cmd_${sessionIndex}` as const,
              identity: claims.identity,
              aggregateIndex: sessionIndex,
              dispositionChainHash: 'b'.repeat(64),
              outcome: firstResult,
            });
          }
          const through = {
            aggregateIndex: 101,
            dispositionChainHash: 'b'.repeat(64),
          };
          const patch = {
            view: aggregateCheckpointView('e'.repeat(64), through),
            range: { from: checkpoint, through, delta: empty },
            resolutions: proofs,
          };
          await node.receiveRange(fresh, patch);
          await node.admissionRejected({
            sessionId: first.sessionId,
            sessionIndex: 102,
            commandName: first.commandName,
            failure: privateFailure,
          });
          await node.close();
          return through;
        });
        const offline = yield* openAggregate(db);
        const pending = yield* Effect.promise(async () => {
          await offline.initializePagedStorage(false);
          expect(
            await offline.readSubmissions({ beforePushIndex: 2, limit: 1 }),
          ).toMatchObject([
            {
              pushIndex: 1,
              id: 'cmd_1',
              aggregateIndex: 1,
              outcome: firstResult,
            },
          ]);
          const latest = await offline.readSubmissions({ limit: 2 });
          expect(latest).toMatchObject([
            { pushIndex: 103, id: null, outcome: null },
            {
              pushIndex: 102,
              id: null,
              outcome: { phase: 'admission', failure: privateFailure },
            },
          ]);
          expect(latest[1]?.outcome).not.toHaveProperty('finalizedAt');
          expect(await offline.snapshot()).toMatchObject({
            metadata: { nodeId, admittedThroughPushIndex: 101 },
            outcomeIndex: 101,
            resources: [{ amount: 1 }],
          });
          await offline.close();
          await db.run(sql`ALTER TABLE counter ADD COLUMN incompatible text`);
          return latest;
        });
        const repair = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          expect(await repair.initializePagedStorage(false)).toMatchObject({
            needsSnapshot: true,
            nodeId,
          });
          await expect(repair.snapshot()).rejects.toMatchObject({
            code: 'node-read-tables-snapshot-required',
          });
          const attachment = {
            ...fresh,
            async readResourceChanges(request: unknown) {
              const page = await fresh.readResourceChanges(request);
              return {
                ...page,
                checkpoint: resolved,
                view: aggregateCheckpointView('e'.repeat(64), resolved),
              };
            },
          };
          await repair.authenticated(attachment.identity);
          await expect(
            repair.receiveRange(
              {
                ...attachment,
                async readPushResolutions() {
                  return { through: 100, hasMore: false, resolutions: [] };
                },
              },
              {
                range: {
                  from: resolved,
                  through: {
                    aggregateIndex: 102,
                    dispositionChainHash: 'd'.repeat(64),
                  },
                  delta: empty,
                },
                view: aggregateCheckpointView('e'.repeat(64), {
                  aggregateIndex: 102,
                  dispositionChainHash: 'd'.repeat(64),
                }),
                resolutions: [],
              },
            ),
          ).rejects.toMatchObject({ code: 'node-push-publication-pending' });
          expect(await repair.readSubmissions({ limit: 2 })).toEqual(pending);
          await expect(repair.snapshot()).rejects.toMatchObject({
            code: 'node-read-tables-snapshot-required',
          });
          await repair.reconcile(attachment);
          expect(await repair.snapshot()).toMatchObject({
            metadata: { nodeId, ...resolved, admittedThroughPushIndex: 101 },
            pushIndex: 103,
            outcomeIndex: 101,
            resources: [{ amount: 1 }],
          });
          expect(await repair.readSubmissions({ limit: 2 })).toEqual(pending);
          expect(
            await repair.readSubmissions({ beforePushIndex: 2, limit: 1 }),
          ).toMatchObject([{ outcome: firstResult }]);
        });
      }),
  );

  it.effect(
    'cannot repair a missing command prerequisite with an authenticated resource snapshot',
    () =>
      Effect.gen(function* () {
        const { db, accept } = yield* aggregateVersion25;
        const { nodeId } = yield* Effect.promise(() =>
          accept({ ...aggregateInput, sessionIndex: 1 }),
        );
        const paged = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          await paged.initializePagedStorage(false);
          await paged.close();
          await db.run(
            sql`UPDATE commands SET disposition='Success',result='null' WHERE pushIndex=1`,
          );
        });
        const blocked = yield* openAggregate(db);
        yield* Effect.promise(async () => {
          const before = await readUpgradeState(db);
          await expect(
            blocked.initializePagedStorage(false),
          ).rejects.toMatchObject({ code: 'node-storage-upgrade-invalid' });
          await blocked.authenticated(blocked.definition.identity);
          const readResourceChanges = vi.fn();
          await expect(
            blocked.reconcile({
              ...blocked.definition,
              nodeId,
              assertCurrent: vi.fn(),
              readResourceChanges,
              readPushResolutions: vi.fn(),
            }),
          ).rejects.toMatchObject({ code: 'node-storage-upgrade-invalid' });
          expect(readResourceChanges).not.toHaveBeenCalled();
          expect(await readUpgradeState(db)).toEqual(before);
        });
      }),
  );
});

describe('Paged ServiceNode recovery', () => {
  it.effect(
    'refreshes the intermediate selected view from a previous format without losing originals',
    () =>
      Effect.gen(function* () {
        const { db, node } = yield* serviceHistory;
        const first = { ...serviceInput, sessionIndex: 1 };
        const second = { ...serviceInput, ...secondInput };
        const outcome = {
          _tag: 'Success' as const,
          success: 'old result',
          finalizedAt: new Date('2027-01-01T00:00:00.000Z'),
        };
        const intermediate = { ...baselineResource, id: 'cnt_transient' };
        const nodeId = yield* Effect.promise(async () => {
          const { nodeId } = await node.accept(first);
          await node.receiveCommand({
            ...success,
            serviceIndex: 1,
            pushIndex: 1,
            outcome,
            delta: { upserted: [], deleted: [] },
          });
          await node.receiveCommand({
            ...foreign,
            serviceIndex: 2,
            delta: { upserted: [intermediate], deleted: [] },
          });
          await node.accept(second);
          await node.close();
          return nodeId;
        });
        const reopened = yield* openServiceNode(db, ServiceNode);
        yield* Effect.promise(async () => {
          await reopened.initializePagedStorage(false);
          const checkpoint = {
            serviceIndex: 3,
            dispositionChainHash: 'f'.repeat(64),
          };
          const before = await reopened.snapshot({ authoritative: true });
          expect(before).toMatchObject({
            metadata: { nodeId, serviceIndex: 2, admittedThroughPushIndex: 1 },
            pushIndex: 2,
            outcomeIndex: 1,
          });
          expect(before.resources).toEqual(
            expect.arrayContaining([baselineResource, intermediate]),
          );

          await reopened.authenticated(serviceIdentity);
          await reopened.reconcile({
            ...reopened.definition,
            nodeId,
            assertCurrent: vi.fn(),
            async readResourceChanges(request) {
              expect(request).toEqual({ afterIndex: null });
              return {
                rows: [
                  {
                    lastIndex: 0,
                    resourceId: baselineResource.id,
                    modelName: baselineResource.modelName,
                    deleted: false,
                    resource: JSON.stringify(baselineResource),
                  },
                ],
                cursor: null,
                checkpoint,
                view:
                  serviceCheckpointView('a'.repeat(64), checkpoint) +
                  '0'.repeat(64),
              };
            },
            async readPushResolutions(request) {
              expect(request).toEqual({ afterPushIndex: 1, through: 3 });
              return { through: 3, hasMore: false, resolutions: [] };
            },
          });
          expect(await reopened.snapshot()).toMatchObject({
            resources: [
              { id: baselineResource.id, amount: baselineResource.amount + 1 },
            ],
            metadata: { ...checkpoint, nodeId, admittedThroughPushIndex: 1 },
            pushIndex: 2,
            outcomeIndex: 1,
          });
          expect(await reopened.readSubmissions({ limit: 2 })).toMatchObject([
            { pushIndex: 2, outcome: null },
            { pushIndex: 1, outcome },
          ]);
        });
      }),
  );

  it.effect(
    'keeps pending originals through migration and installs only complete recovery',
    () =>
      Effect.gen(function* () {
        const { db, node } = yield* serviceHistory;
        const first = { ...serviceInput, sessionIndex: 1 };
        const second = { ...serviceInput, ...secondInput };
        const retained = yield* Effect.promise(async () => {
          const submission = await node.accept(first);
          await node.accept(second);
          await node.close();
          return submission;
        });
        const reopened = yield* openServiceNode(db, ServiceNode);
        yield* Effect.promise(async () => {
          await expect(reopened.initializePagedStorage(false)).resolves.toEqual(
            {
              created: false,
              needsSnapshot: false,
              nodeId: retained.nodeId,
            },
          );
          expect(await reopened.snapshot()).toMatchObject({
            metadata: { nodeId: retained.nodeId, serviceIndex: 0 },
            resources: [{ amount: baselineResource.amount + 2 }],
          });
          await reopened.requireFreshConfirmedView(() => true);
          await reopened.authenticated(serviceIdentity);
          const base = {
            ...reopened.definition,
            nodeId: retained.nodeId,
            assertCurrent: vi.fn(),
          };
          const binding = 'b'.repeat(64);
          const checkpoint = {
            serviceIndex: 9,
            dispositionChainHash: 'a'.repeat(64),
          };
          const view =
            serviceCheckpointView(binding, checkpoint) + '0'.repeat(64);
          const row = {
            modelName: baselineResource.modelName,
            resourceId: baselineResource.id,
            lastIndex: 9,
            deleted: false as const,
            resource: JSON.stringify(baselineResource),
          };
          await expect(
            reopened.reconcile({
              ...base,
              async readResourceChanges(request) {
                if ('cursor' in request) throw new Error('interrupted');
                expect(request).toEqual({ afterIndex: null });
                return {
                  rows: [row],
                  cursor: {
                    lastIndex: row.lastIndex,
                    modelName: row.modelName,
                    resourceId: row.resourceId,
                    startedAtIndex: 9,
                    binding,
                  },
                  checkpoint: null,
                  view: null,
                };
              },
              async readPushResolutions() {
                throw new Error('unfinished resource transfer');
              },
            }),
          ).rejects.toThrow('interrupted');
          expect(await reopened.snapshot()).toMatchObject({
            metadata: { nodeId: retained.nodeId, serviceIndex: null },
            pushIndex: 2,
            outcomeIndex: 0,
            resources: [],
          });
          await reopened.reconcile({
            ...base,
            async readResourceChanges(request) {
              expect(request).toEqual({ afterIndex: null });
              return { rows: [row], cursor: null, checkpoint, view };
            },
            async readPushResolutions(request) {
              expect(request).toEqual({ afterPushIndex: 0, through: 9 });
              return { through: 9, resolutions: [], hasMore: false };
            },
          });
          const installed = await reopened.snapshot();
          expect(installed).toMatchObject({
            metadata: { ...checkpoint, admittedThroughPushIndex: 0 },
            pushIndex: 2,
            outcomeIndex: 0,
            resources: [{ amount: baselineResource.amount + 2 }],
          });

          const next = {
            serviceIndex: 11,
            dispositionChainHash: 'c'.repeat(64),
          };
          const resolution = {
            nodeId: retained.nodeId,
            identity: serviceIdentity.claims.identity,
            sessionId: first.sessionId,
            sessionName: first.sessionName,
            commandName: first.commandName,
            contractVersion: first.contractVersion,
            serviceName: first.serviceName,
            serviceVersion: serviceIdentity.serviceVersion,
            actorName: first.actorName,
            actorVersion: first.actorVersion,
          };
          const successOutcome = {
            _tag: 'Success' as const,
            success: 'no-op',
            finalizedAt: new Date('2027-01-01T00:00:00.000Z'),
          };
          const failedOutcome = {
            _tag: 'Failure' as const,
            failure: privateFailure,
            finalizedAt: new Date('2027-01-01T00:00:01.000Z'),
          };
          const update: Parameters<ServiceNode['reconcile']>[0] = {
            ...base,
            async readResourceChanges(request) {
              expect(request).toEqual({
                afterIndex: 9,
                dispositionChainHash: checkpoint.dispositionChainHash,
                view,
              });
              return {
                rows: [],
                cursor: null,
                checkpoint: next,
                view: serviceCheckpointView(binding, next) + '0'.repeat(64),
              };
            },
            async readPushResolutions(request) {
              expect(request).toEqual({ afterPushIndex: 0, through: 11 });
              return {
                through: 11,
                hasMore: false,
                resolutions: [
                  {
                    ...resolution,
                    payload: first.payload,
                    id: assignedA,
                    pushIndex: 1,
                    sessionIndex: 1,
                    serviceIndex: 10,
                    dispositionChainHash: 'e'.repeat(64),
                    outcome: successOutcome,
                  },
                  {
                    ...resolution,
                    payload: second.payload,
                    id: assignedB,
                    pushIndex: 2,
                    sessionIndex: 2,
                    serviceIndex: 11,
                    dispositionChainHash: next.dispositionChainHash,
                    outcome: failedOutcome,
                  },
                ],
              };
            },
          };
          await expect(
            reopened.reconcile(update, {
              ...next,
              dispositionChainHash: 'f'.repeat(64),
            }),
          ).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          expect(await reopened.snapshot()).toEqual(installed);
          const received = Promise.withResolvers<void>();
          const release = Promise.withResolvers<void>();
          const stale = reopened.reconcile({
            ...update,
            async readPushResolutions(request) {
              const page = await update.readPushResolutions(request);
              received.resolve();
              await release.promise;
              return page;
            },
          });
          const staleResult = expect(stale).rejects.toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
          await received.promise;
          await reopened.reconcile(update, next);
          release.resolve();
          await staleResult;
          expect(await reopened.snapshot()).toMatchObject({
            metadata: { ...next, admittedThroughPushIndex: 2 },
            pushIndex: 2,
            outcomeIndex: 2,
            resources: [baselineResource],
          });
          expect(await reopened.readSubmissions({ limit: 2 })).toMatchObject([
            { pushIndex: 2, serviceIndex: 11, outcome: failedOutcome },
            { pushIndex: 1, serviceIndex: 10, outcome: successOutcome },
          ]);
        });
      }),
  );
});
