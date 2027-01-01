import { assert, describe, expect, it } from '@effect/vitest';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import type { IAggregateAttachment } from '@zerospin/core/AggregateNode/stageConfirmedChanges';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import type { IAggregatePushResolution } from '@zerospin/core/aggregateSession/AggregatePushResolutionSchema';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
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
import type { INodeOptimisticView } from '@zerospin/core/Node/makeNodeOptimisticView';
import type { INodeRetention } from '@zerospin/core/Node/NodeCommandCoverage';
import type {
  IAggregateNodeDelivery,
  INodeDelivery,
  INodeStream,
  INodeSubscriber,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { serviceCheckpointView } from '@zerospin/core/serviceSession/serviceCheckpointView';
import type { IServicePushResolution } from '@zerospin/core/serviceSession/ServicePushResolutionSchema';
import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import type { IServiceSessionDefinition } from '@zerospin/core/serviceSession/types';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { primitives } from '@zerospin/shapes';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';

import { openMemory, openTestDb } from '../../../tests/support/openTestDb.ts';

import {
  assignedA,
  assignedB,
  baselineResource,
  counterV1,
  models,
} from './fixtures/recovery/counter.ts';
import { observeInstallation } from './fixtures/recovery/installation.ts';
import { LegacyServiceNode } from './fixtures/recovery/LegacyServiceNode.ts';
import {
  fixtureView,
  seedPagedAggregateNode,
} from './fixtures/recovery/seedPagedAggregateNode.ts';
import type { IRecoveryNode } from './fixtures/recovery/types.ts';
import { nodeDb, openReplica } from './nodeDb.ts';

const seeded = [
  baselineResource,
  ...Array.from({ length: 64 }, (_, i) => ({
    ...baselineResource,
    id: 'cnt_other' + i,
  })),
];
const privateFailure = {
  _tag: 'ZerospinError' as const,
  code: 'publication-rejected',
  scope: 'contract' as const,
  message: 'Private A failure',
  status: null,
  extra: { command: 'A' },
};

function observeResources(client: ISqliteClient, statements: string[]) {
  const prepare = client.sqlite3.statements;
  client.sqlite3.statements = (db, query, options) => {
    if (
      /\b(?:from|into|update) ["`]?(?:counter|selection)\b|foreign_key_check/i.test(
        query,
      )
    ) {
      statements.push(query);
    }
    return prepare(db, query, options);
  };
  return client;
}

function readSharedCounter(db: ISqliteDrizzleDb) {
  return db
    .select()
    .from(counterV1.drizzleSchema)
    .where(eq(counterV1.drizzleSchema.id, 'cnt_shared'))
    .get();
}

const actor = { actorName: 'member', actorVersion: 1, sessionName: 'counter' };
const binding = { systemName: 'publication', ...actor };
const identity = {
  ...binding,
  apiUrl: 'https://publication.example',
  publishableKey: 'pub_publication',
  definitionHash: 'publication',
};
const aggregate = {
  aggregateName: 'publication',
  aggregateVersion: 1,
  aggregateId: 'publication',
  claims: {
    aggregateId: 'publication',
    identity: { userId: 'member' },
    projection: {},
    identityBindings: {},
  },
};
const service = {
  serviceName: 'publication',
  claims: { identity: { userId: 'member' }, identityBindings: {} },
};
const aggregateSession = {
  ...binding,
  aggregateName: aggregate.aggregateName,
  aggregateVersion: 1,
};
const serviceSession = {
  ...binding,
  serviceName: service.serviceName,
  serviceVersion: 1,
};
const original = {
  ...actor,
  sessionId: 'sesn_publication',
  commandName: 'increment',
  contractVersion: 1,
  id: null,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  stagingOutcome: { result: 1, completedAt: '2026-10-26T01:00:00.000Z' },
} as const;
const aggregateInput = { ...original, ...aggregate, payload: '{"step":1}' };
const serviceInput = { ...original, ...service, payload: '{}' };
const baseline = {
  dispositionChainHash: '0'.repeat(64),
  resolvedThrough: 0,
  resources: seeded,
};
const empty = { upserted: [], deleted: [] };
const rejected = {
  pushIndex: 1,
  id: assignedA,
  commandName: 'increment',
  dispositionChainHash: '1'.repeat(64),
  failure: privateFailure,
  delta: empty,
} as const;
const serviceRejection = {
  ...rejected,
  serviceIndex: 1,
  outcome: {
    _tag: 'Failure',
    failure: privateFailure,
    finalizedAt: new Date(42),
  },
} as const;
const serviceSuccess = {
  _tag: 'Success',
  success: 1,
  finalizedAt: new Date(42),
} as const;
const foreign = {
  id: 'cmd_foreign',
  commandName: 'foreignChange',
  dispositionChainHash: '2'.repeat(64),
  failure: null,
  delta: { upserted: [{ ...baselineResource, amount: 20 }], deleted: [] },
} as const;
const projectionStorage = Effect.gen(function* () {
  const storage = yield* openTestDb({});
  const statements: string[] = [];
  const db = nodeDb(observeResources(storage.db.$client, statements));
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const projection = {
    openMemory: async () => observeResources(await openMemory(), statements),
    runSync,
  };
  return { db, statements, projection };
});

function openAggregate(definition: IAggregateSessionDefinition) {
  return Effect.gen(function* () {
    const { db, statements, projection } = yield* projectionStorage;
    const view = yield* Effect.promise(() =>
      makeAggregateNodeOptimisticView({
        sessionDefinition: definition,
        ...projection,
      }),
    );
    const node = new AggregateNode(
      db,
      {
        identity: { ...identity, ...aggregate },
        lock: makeAggregateSessionLock(definition),
      },
      view,
      definition,
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
    return { node, statements, runSync: projection.runSync };
  });
}
function openServiceNode<N extends ServiceNode>(
  definition: IServiceSessionDefinition,
  Node: new (...args: ConstructorParameters<typeof ServiceNode>) => N,
) {
  return Effect.gen(function* () {
    const { db, statements, projection } = yield* projectionStorage;
    const view = yield* Effect.promise(() =>
      makeServiceNodeOptimisticView({
        sessionDefinition: definition,
        ...projection,
      }),
    );
    const node = new Node(
      db,
      {
        identity: { ...identity, ...service, serviceVersion: 1 },
        lock: makeServiceSessionLock(definition),
      },
      view,
      definition,
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
    return { node, statements, runSync: projection.runSync };
  });
}

function openService(definition: IServiceSessionDefinition) {
  return openServiceNode(definition, LegacyServiceNode);
}

const projections = {
  counter: { model: counterV1, fields: ['amount'] },
} as const;
const operations = { update: counterV1.operations.update };
function increment(replay: { evaluations: number; interrupt: boolean }) {
  return {
    version: 1,
    result: Schema.Number,
    models: projections,
    operations,
    program: Effect.fn('increment')(function* (
      props: IContractProgramInput<
        { db: IContractReadDb<IProjectedReadModels<typeof projections>> },
        typeof operations
      >,
    ) {
      const { db, operations } = props;
      replay.evaluations++;
      if (replay.interrupt) {
        replay.interrupt = false;
        return yield* Effect.interrupt;
      }
      const row = yield* db.findFirst(counterV1, {
        where: { id: { eq: 'cnt_shared' } },
      });
      if (!row) throw new Error('Missing seeded counter');
      yield* operations.update({
        resourceId: row.id,
        attributes: { amount: row.amount + 1 },
      });
      return row.amount + 1;
    }),
  } as const;
}

const aggregateCounter = Effect.gen(function* () {
  const replay = { evaluations: 0, interrupt: false };
  const definition = makeAggregateSessionDefinition<ISystem>()({
    identity: makeIdentity({ userId: primitives.text() }),
    ...aggregateSession,
    models,
    contracts: {
      increment: makeContract({
        definition: defineAggregateContract('increment'),
        ...increment(replay),
        payload: { step: primitives.integer() },
      }),
    },
  });
  const opened = yield* openAggregate(definition);
  const attachment = yield* Effect.promise(() =>
    seedPagedAggregateNode(opened.node, baseline.resources),
  );
  const initial = yield* Effect.promise(() =>
    opened.node.synchronizationProgress(),
  );
  return {
    ...opened,
    definition,
    replay,
    attachment,
    initialIndex: initial.nodeIndex,
  };
});
function serviceCounterDefinition(replay: {
  evaluations: number;
  interrupt: boolean;
}) {
  const serviceIncrement = makeContract({
    definition: defineServiceContract('increment'),
    ...increment(replay),
    payload: {},
  });
  return makeServiceSessionDefinition({
    identity: makeIdentity({ userId: primitives.text() }),
    ...serviceSession,
    models,
    contracts: { increment: serviceIncrement },
  });
}

const serviceCounter = Effect.gen(function* () {
  const replay = { evaluations: 0, interrupt: false };
  const definition = serviceCounterDefinition(replay);
  const opened = yield* openService(definition);
  yield* Effect.promise(async () => {
    await opened.node.initialize();
    await opened.node.initializeBaseline({ ...baseline, serviceIndex: 3 });
  });
  return { ...opened, definition, replay, initialIndex: 0 };
});

const pagedServiceCounter = Effect.gen(function* () {
  const replay = { evaluations: 0, interrupt: false };
  const definition = serviceCounterDefinition(replay);
  const { node } = yield* openServiceNode(definition, ServiceNode);
  const { nodeId } = yield* Effect.promise(() => node.initializePagedStorage());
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
      .sort((left, right) => (left.resourceId < right.resourceId ? -1 : 1));
    return node.reconcile({
      ...node.definition,
      nodeId,
      assertCurrent() {
        // These pages all belong to the fixture's authenticated Node.
      },
      async readResourceChanges() {
        return {
          rows,
          cursor: null,
          checkpoint,
          view:
            serviceCheckpointView('a'.repeat(64), checkpoint) + '0'.repeat(64),
        };
      },
      async readPushResolutions() {
        return { through: serviceIndex, hasMore: false, resolutions };
      },
    });
  };
  yield* Effect.promise(async () => {
    await node.authenticated(node.definition.identity);
    await install(3, baseline.dispositionChainHash, baseline.resources);
  });
  return { node, nodeId, replay, install };
});

type IProjectionNode = IRecoveryNode & {
  accept(
    command: INodeStream['command'],
    expectedNodeId: string,
  ): Promise<INodeRetention>;
  subscribe(subscriber: INodeSubscriber<INodeStream>): Promise<unknown>;
};
type ICounter = {
  node: IProjectionNode;
  replay: { evaluations: number };
  statements: string[];
  initialIndex: number;
  attachment?: IAggregateAttachment;
};

const counters = [
  {
    name: 'Aggregate',
    open: aggregateCounter,
    input: aggregateInput,
    index: 'aggregateIndex',
    invalidPayload: '{}',
    rejection: { ...rejected, aggregateIndex: 1 },
    success: { ...rejected, aggregateIndex: 1, failure: null },
    change: { ...foreign, aggregateIndex: 2 },
    position: 2,
  },
  {
    name: 'Service',
    open: serviceCounter,
    input: serviceInput,
    index: 'serviceIndex',
    invalidPayload: '{"extra":1}',
    rejection: serviceRejection,
    success: {
      ...rejected,
      serviceIndex: 1,
      failure: null,
      outcome: serviceSuccess,
    },
    change: { ...foreign, serviceIndex: 4 },
    position: 4,
  },
] as const;
const genesis = {
  aggregateIndex: 0,
  dispositionChainHash: baseline.dispositionChainHash,
};

function incrementResolution(
  nodeId: string,
  evidence: Pick<
    IAggregatePushResolution,
    'id' | 'aggregateIndex' | 'dispositionChainHash' | 'outcome'
  >,
): IAggregatePushResolution {
  const {
    claims,
    nodeIndex: _nodeIndex,
    stagingOutcome: _stagingOutcome,
    ...command
  } = aggregateInput;
  return {
    ...command,
    ...evidence,
    nodeId,
    pushIndex: 1,
    sessionIndex: 1,
    identity: claims.identity,
  };
}

const unbounded = (statements: string[]) =>
  statements.filter(query => !/where|insert/i.test(query));
const readStorage = async (node: IRecoveryNode) => ({
  commands: await node.db.all(sql`SELECT * FROM commands ORDER BY nodeIndex`),
  metadata: await node.db.all(sql`SELECT * FROM nodeMetadata`),
  resources: await node.db.all(sql`SELECT * FROM counter ORDER BY id`),
});

describe.each(counters)('$name publication', setup => {
  const { input, index, invalidPayload, position } = setup;
  const open: Effect.Effect<ICounter, unknown, Scope.Scope> = setup.open;

  const admission = { _tag: 'Admitted', id: assignedA } as const;
  const conflict = 'node-admission-conflict';
  const invalidPosition = 'node-admission-result-invalid';
  for (const [name, pushIndex, code] of [
    ['zero', 0, invalidPosition],
    ['fractional position', 1.5, invalidPosition],
    ['unsafe position', Number.MAX_SAFE_INTEGER + 1, invalidPosition],
    ['missing next push', 1, conflict],
  ] as const) {
    it.effect(`refuses admission at ${name}`, () =>
      Effect.gen(function* () {
        const { node } = yield* open;
        yield* Effect.promise(async () => {
          const before = await readStorage(node);
          await expect(
            node.admitted({ pushIndex, admission }),
          ).rejects.toMatchObject({ code });
          expect(await readStorage(node)).toEqual(before);
        });
      }),
    );
  }

  it.effect('ignores an admission from a retired connection', () =>
    Effect.gen(function* () {
      const { node } = yield* open;
      yield* Effect.promise(async () => {
        await node.accept({ ...input, sessionIndex: 1 });
        const before = await readStorage(node);
        await node.admitted({ pushIndex: 1, admission }, () => false);
        expect(await readStorage(node)).toEqual(before);
      });
    }),
  );

  it.effect('cannot skip an earlier retained push', () =>
    Effect.gen(function* () {
      const { node } = yield* open;
      yield* Effect.promise(async () => {
        await node.accept({ ...input, sessionIndex: 1 });
        await node.accept({ ...input, sessionIndex: 2 });
        const before = await readStorage(node);
        await expect(
          node.admitted({ pushIndex: 2, admission }),
        ).rejects.toMatchObject({ code: conflict });
        expect(await readStorage(node)).toEqual(before);
      });
    }),
  );

  it.effect.each([
    { name: 'another ID for the resolved push', pushIndex: 1, id: assignedB },
    { name: 'the same ID for another push', pushIndex: 2, id: assignedA },
  ])('refuses $name', ({ pushIndex, id }) =>
    Effect.gen(function* () {
      const { node, attachment } = yield* open;
      yield* Effect.promise(async () => {
        await node.accept({ ...input, sessionIndex: 1 });
        const accept = node.accept.bind(node);
        if (node instanceof AggregateNode) {
          assert(attachment);
          const through = {
            aggregateIndex: 1,
            dispositionChainHash: rejected.dispositionChainHash,
          };
          await node.receiveRange(attachment, {
            range: { from: genesis, through, delta: empty },
            view: aggregateCheckpointView(fixtureView, through),
            resolutions: [
              incrementResolution(attachment.nodeId, {
                ...through,
                id: assignedA,
                outcome: serviceSuccess,
              }),
            ],
          });
        } else {
          assert(node instanceof LegacyServiceNode && setup.name === 'Service');
          await node.receiveCommand(setup.success);
        }
        await accept({ ...input, sessionIndex: 2 });
        const before = await readStorage(node);
        await expect(
          node.admitted({ pushIndex, admission: { _tag: 'Admitted', id } }),
        ).rejects.toMatchObject({ code: conflict });
        expect(await readStorage(node)).toEqual(before);
      });
    }),
  );

  it.effect.each([
    { name: 'malformed JSON', change: { payload: '{' } },
    { name: 'wrong payload shape', change: { payload: invalidPayload } },
    {
      name: 'invalid staging time',
      change: {
        stagingOutcome: { ...input.stagingOutcome, completedAt: 'invalid' },
      },
    },
    { name: 'Session index zero', change: { sessionIndex: 0 } },
  ])('refuses $name before the first snapshot', ({ change }) =>
    Effect.gen(function* () {
      const { node, replay, initialIndex } = yield* open;
      const command = { ...input, sessionIndex: 1, ...change };
      yield* Effect.promise(async () => {
        const before = await readStorage(node);
        await expect(node.accept(command)).rejects.toMatchObject({
          code: 'node-command-invalid',
        });
        expect(await readStorage(node)).toEqual(before);
        expect(await node.snapshot()).toMatchObject({
          nodeIndex: initialIndex,
          pushIndex: 0,
          commandCoverage: [],
        });
        expect(replay.evaluations).toBe(0);
      });
    }),
  );

  const stale = { producer: 'node_replaced', code: 'outbox-source-replaced' };
  it.effect.each([
    { ...stale, name: 'a stale original', sessionIndex: 2, change: {} },
    { ...stale, name: 'a stale retry', sessionIndex: 1, change: {} },
    {
      name: 'a changed retry',
      producer: null,
      sessionIndex: 1,
      change: { payload: '{"changed":true}' },
      code: 'node-command-input-conflict',
    },
  ])('refuses $name without allocation, replay or publication', row =>
    Effect.gen(function* () {
      const { node, replay } = yield* open;
      const command = { ...input, sessionIndex: 1 };
      const submitted = {
        ...input,
        sessionIndex: row.sessionIndex,
        ...row.change,
      };
      yield* Effect.promise(async () => {
        const allocation = await node.accept(command);
        const deliveries: INodeDelivery<INodeStream>[] = [];
        await node.subscribe({
          sessionId: command.sessionId,
          requests: () => [command],
          async view(delivery) {
            deliveries.push(delivery);
          },
        });
        const before = await readStorage(node);
        const producer = row.producer ?? allocation.nodeId;
        await expect(node.accept(submitted, producer)).rejects.toMatchObject({
          code: row.code,
        });
        expect(await readStorage(node)).toEqual(before);
        expect(deliveries).toMatchObject([
          {
            _tag: 'Snapshot',
            commandCoverage: [{ ...allocation, resolution: null }],
          },
        ]);
        expect(replay.evaluations).toBe(1);
      });
    }),
  );
  it.effect(
    'publishes a prediction during attachment and only evidence on retry',
    () =>
      Effect.gen(function* () {
        const { node, replay, initialIndex } = yield* open;
        const a = { ...input, sessionIndex: 1 };
        const b = { ...input, sessionIndex: 2 };
        const tracked: INodeStream['command'][] = [];
        const unrelated: INodeStream['command'][] = [];
        const first = Promise.withResolvers<INodeDelivery<INodeStream>>();
        const retry = Promise.withResolvers<INodeDelivery<INodeStream>>();
        yield* Effect.promise(async () => {
          await node.subscribe({
            sessionId: 'sesn_other',
            requests: () => [],
            trackOwnCommand: command => unrelated.push(command),
            view: async () => undefined,
          });
          await node.subscribe({
            sessionId: a.sessionId,
            requests: () => [a, b],
            trackOwnCommand: command => tracked.push(command),
            async view(delivery) {
              if (delivery._tag === 'Snapshot') {
                expect(delivery.commandCoverage).toMatchObject([
                  { nodeId: null },
                  { nodeId: null },
                ]);
                expect((await node.snapshot()).nodeIndex).toBe(initialIndex);
                await node.accept(a);
              } else if (delivery.afterNodeIndex === initialIndex) {
                first.resolve(delivery);
              } else {
                retry.resolve(delivery);
              }
            },
          });
          expect(await first.promise).toMatchObject({
            _tag: 'Delta',
            afterNodeIndex: initialIndex,
            nodeIndex: initialIndex + 1,
            delta: { upserted: [{ id: 'cnt_shared', amount: 1 }], deleted: [] },
            commandCoverage: [
              { nodeIndex: initialIndex + 1, pushIndex: 1, resolution: null },
            ],
          });
          const retained = await node.accept(a);
          expect(await retry.promise).toMatchObject({
            _tag: 'Delta',
            afterNodeIndex: initialIndex + 1,
            nodeIndex: initialIndex + 1,
            delta: empty,
            commandCoverage: [{ ...retained, resolution: null }],
          });
          expect(tracked).toEqual([a]);
          expect(unrelated).toEqual([]);
          expect(replay.evaluations).toBe(1);
        });
      }),
  );

  it.effect(
    'replays once for a batch and publishes the failure only to its Session',
    () =>
      Effect.gen(function* () {
        const { node, replay, statements, attachment, initialIndex } =
          yield* open;
        const a = { ...input, sessionIndex: 1 };
        const b = {
          ...input,
          sessionIndex: 2,
          stagingOutcome: { ...input.stagingOutcome, result: 2 },
        };
        const owner = Promise.withResolvers<INodeDelivery<INodeStream>>();
        const other = Promise.withResolvers<INodeDelivery<INodeStream>>();
        yield* Effect.promise(async () => {
          await node.subscribe({
            sessionId: a.sessionId,
            requests: () => [a, b],
            async view(delivery) {
              if (delivery.nodeIndex === 4) owner.resolve(delivery);
            },
          });
          await node.subscribe({
            sessionId: 'sesn_other',
            requests: () => [],
            async view(delivery) {
              if (delivery.nodeIndex === 4) other.resolve(delivery);
            },
          });
          statements.length = 0;
          await node.accept(a);
          const retained = await node.accept(b);
          expect(replay.evaluations).toBe(2);
          const accept = node.accept.bind(node);
          if (node instanceof AggregateNode) {
            assert(attachment);
            const through = {
              aggregateIndex: 2,
              dispositionChainHash: foreign.dispositionChainHash,
            };
            await node.receiveRange(attachment, {
              range: { from: genesis, through, delta: foreign.delta },
              view: aggregateCheckpointView(fixtureView, through),
              resolutions: [
                incrementResolution(attachment.nodeId, {
                  aggregateIndex: 1,
                  dispositionChainHash: rejected.dispositionChainHash,
                  id: assignedA,
                  outcome: serviceRejection.outcome,
                }),
              ],
            });
          } else {
            assert(
              node instanceof LegacyServiceNode && setup.name === 'Service',
            );
            await node.receiveCommand(setup.rejection, setup.change);
          }
          const delta = {
            upserted: [{ id: 'cnt_shared', amount: 21 }],
            deleted: [],
          };
          expect(await owner.promise).toMatchObject({
            _tag: 'Delta',
            nodeIndex: 4,
            pushIndex: 2,
            outcomeIndex: 1,
            metadata: {
              [index]: position,
              admittedThroughPushIndex: 1,
              dispositionChainHash: setup.change.dispositionChainHash,
            },
            delta,
            commandCoverage: [
              {
                nodeIndex: initialIndex + 1,
                pushIndex: 1,
                resolution: { id: assignedA, failure: privateFailure },
              },
            ],
          });
          expect(await other.promise).toMatchObject({
            _tag: 'Delta',
            commandCoverage: [],
            delta,
          });
          expect(await accept(b)).toEqual(retained);
          expect(replay.evaluations).toBe(3);
          expect(statements.some(query => /insert/i.test(query))).toBe(true);
          expect(unbounded(statements)).toEqual([]);
        });
      }),
  );
});

const noChange = {
  id: 'cmd_late',
  commandName: 'increment',
  dispositionChainHash: '1'.repeat(64),
  failure: null,
  delta: empty,
} as const;
const pendingRow = {
  commandName: original.commandName,
  sessionIndex: 1,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  inverseOperations: null,
  failure: null,
  stagingOutcome: {
    result: 1,
    completedAt: new Date(original.stagingOutcome.completedAt),
  },
};

describe('Late resolutions', () => {
  it.effect(
    'Aggregate resolves a missing private result from an already installed range',
    () =>
      Effect.gen(function* () {
        const {
          node,
          definition,
          statements,
          runSync,
          attachment,
          initialIndex,
        } = yield* aggregateCounter;
        const command = { ...aggregateInput, sessionIndex: 1 };
        const { tables, schema } = aggregateSessionRepoDbConfig;
        const { commands } = schema;
        const origin = yield* openReplica(models, tables);
        const bystander = yield* openReplica(models, tables);
        origin
          .insert(commands)
          .values(
            yield* tables.commands.encodeRow({
              ...pendingRow,
              payload: command.payload,
              aggregateIndex: null,
            }),
          )
          .run();
        const final = { ...noChange, aggregateIndex: 1 } as const;
        const through = {
          aggregateIndex: final.aggregateIndex,
          dispositionChainHash: final.dispositionChainHash,
        };
        const range = { from: genesis, through, delta: empty };
        const view = aggregateCheckpointView(fixtureView, through);
        yield* Effect.promise(async () => {
          await node.accept(command);
          await node.receiveRange(attachment, { range, view, resolutions: [] });
          const installs = [];
          for (const [db, sessionId, requests] of [
            [origin, command.sessionId, [command]],
            [bystander, 'sesn_bystander', []],
          ] as const) {
            const replica = { db, definition, sessionId };
            const stream = observeInstallation<IAggregateNodeDelivery>(input =>
              runSync(installAggregateNodeView({ ...replica, ...input })),
            );
            const { detach } = await node.subscribe({
              sessionId,
              requests: () => requests,
              view: stream.view,
            });
            installs.push({ db, delta: stream.next().finally(detach) });
            expect(readSharedCounter(db)).toMatchObject({ amount: 1 });
          }
          statements.length = 0;
          await node.receiveRange(attachment, {
            range,
            view,
            resolutions: [
              incrementResolution(attachment.nodeId, {
                ...through,
                id: final.id,
                outcome: serviceSuccess,
              }),
            ],
          });
          for (const { db, delta } of installs) {
            expect(await delta).toMatchObject({
              _tag: 'Delta',
              afterNodeIndex: initialIndex + 2,
              nodeIndex: initialIndex + 3,
              pushIndex: 1,
              outcomeIndex: 1,
              metadata: {
                aggregateIndex: 1,
                dispositionChainHash: final.dispositionChainHash,
                admittedThroughPushIndex: 1,
              },
              delta: { upserted: [{ amount: 0 }], deleted: [] },
              commandCoverage:
                db === origin
                  ? [{ pushIndex: 1, resolution: { id: final.id } }]
                  : [],
            });
            expect(readSharedCounter(db)).toMatchObject({ amount: 0 });
          }
          expect(unbounded(statements)).toEqual([]);
          expect(origin.select().from(commands).all()).toMatchObject([
            {
              sessionIndex: 1,
              pushIndex: 1,
              aggregateIndex: 1,
              inverseOperations: null,
            },
          ]);
          expect(bystander.select().from(commands).all()).toEqual([]);

          const next = { ...command, sessionIndex: 2 };
          await node.accept(next);
          const pendingCommands = [command, next];
          const current = await node.snapshot({ pendingCommands });
          await node.close();
          const reopened = new AggregateNode(
            node.db,
            node.definition,
            await makeAggregateNodeOptimisticView({
              sessionDefinition: definition,
              openMemory,
              runSync,
            }),
            definition,
          );
          try {
            await reopened.initializePagedStorage(false);
            await reopened.authenticated(reopened.definition.identity);
            const { resources, ...fresh } = await reopened.snapshot({
              pendingCommands,
            });
            const { resources: previous, ...before } = current;
            expect(new Set(resources)).toEqual(new Set(previous));
            expect(fresh).toEqual(before);
          } finally {
            await reopened.close();
          }
        });
      }),
  );

  it.effect(
    'Service joins a repeated final by push behind an unresolved original without advancing nodeIndex',
    () =>
      Effect.gen(function* () {
        const { node, definition, statements, runSync } = yield* serviceCounter;
        const command = { ...serviceInput, sessionIndex: 1 };
        const { tables, schema } = serviceSessionRepoDbConfig;
        const { commands } = schema;
        const origin = yield* openReplica(models, tables);
        const bystander = yield* openReplica(models, tables);
        origin
          .insert(commands)
          .values(
            yield* tables.commands.encodeRow({
              ...pendingRow,
              payload: command.payload,
              serviceIndex: null,
            }),
          )
          .run();
        const final = { ...noChange, serviceIndex: 4 } as const;
        yield* Effect.promise(async () => {
          await node.accept({ ...command, sessionId: 'sesn_first' });
          await node.accept(command);
          for (const pushIndex of [1, 2]) {
            await node.admitted({
              pushIndex,
              admission: { _tag: 'AlreadyAdmitted' },
            });
          }
          await node.receiveCommand(final);
          const installs = [];
          for (const [db, sessionId, requests] of [
            [origin, command.sessionId, [command]],
            [bystander, 'sesn_bystander', []],
          ] as const) {
            const replica = { db, definition, sessionId };
            const stream = observeInstallation<IServiceNodeDelivery>(input =>
              runSync(installServiceNodeView({ ...replica, ...input })),
            );
            const { detach } = await node.subscribe({
              sessionId,
              requests: () => requests,
              view: stream.view,
            });
            installs.push({ db, delta: stream.next().finally(detach) });
            expect(readSharedCounter(db)).toMatchObject({ amount: 2 });
          }
          statements.length = 0;
          await node.receiveCommand({
            ...final,
            pushIndex: 2,
            outcome: serviceSuccess,
          });
          for (const { db, delta } of installs) {
            expect(await delta).toMatchObject({
              _tag: 'Delta',
              afterNodeIndex: 3,
              nodeIndex: 3,
              pushIndex: 2,
              outcomeIndex: 0,
              metadata: {
                serviceIndex: 4,
                dispositionChainHash: final.dispositionChainHash,
                admittedThroughPushIndex: 2,
              },
              delta: { upserted: [{ amount: 1 }], deleted: [] },
              commandCoverage:
                db === origin
                  ? [{ pushIndex: 2, resolution: { id: final.id } }]
                  : [],
            });
            expect(readSharedCounter(db)).toMatchObject({ amount: 1 });
          }
          expect(unbounded(statements)).toEqual([]);
          expect(origin.select().from(commands).all()).toMatchObject([
            {
              sessionIndex: 1,
              pushIndex: 2,
              serviceIndex: 4,
              inverseOperations: null,
            },
          ]);
          expect(bystander.select().from(commands).all()).toEqual([]);
        });
      }),
  );

  it.effect(
    'Service resolves a historical final without restoring its old row',
    () =>
      Effect.gen(function* () {
        const { node, statements } = yield* serviceCounter;
        const command = { ...serviceInput, sessionIndex: 1 };
        const late = Promise.withResolvers<IServiceNodeDelivery>();
        yield* Effect.promise(async () => {
          await node.subscribe({
            sessionId: command.sessionId,
            requests: () => [command],
            async view(delivery) {
              if (delivery.nodeIndex === 2) late.resolve(delivery);
            },
          });
          statements.length = 0;
          await node.accept(command);
          await node.admitted({
            pushIndex: 1,
            admission: { _tag: 'Admitted', id: noChange.id },
          });
          await node.receiveCommand({
            ...noChange,
            pushIndex: 1,
            serviceIndex: 2,
            outcome: serviceSuccess,
            delta: {
              upserted: [{ ...baselineResource, amount: 999 }],
              deleted: [],
            },
          });
          expect(await late.promise).toMatchObject({
            _tag: 'Delta',
            nodeIndex: 2,
            outcomeIndex: 1,
            metadata: {
              serviceIndex: 3,
              admittedThroughPushIndex: 1,
              dispositionChainHash: baseline.dispositionChainHash,
            },
            delta: { upserted: [{ amount: 0 }], deleted: [] },
            commandCoverage: [
              {
                nodeIndex: 1,
                pushIndex: 1,
                resolution: { serviceIndex: 2, id: noChange.id },
              },
            ],
          });
          expect(unbounded(statements)).toEqual([]);
        });
      }),
  );
});

describe('Service projection recovery', () => {
  // 1. Interrupt a pending edit after a historical final. 2. Recover both from storage.
  it.effect(
    'Service replaces a failed projection from committed rows without repairing storage',
    () =>
      Effect.gen(function* () {
        const { node, nodeId, replay, install } = yield* pagedServiceCounter;
        const resolved = { ...serviceInput, sessionIndex: 1 };
        const pending = { ...serviceInput, sessionIndex: 2 };
        const pendingCommands = [resolved, pending];
        const recovered = Promise.withResolvers<IServiceNodeDelivery>();
        let storageRepairs = 0;
        node.setConnectedRecoveryHandler(() => {
          storageRepairs++;
          return true;
        });
        yield* Effect.promise(async () => {
          // 1 — Bind an earlier outcome before interrupting replay of the next edit.
          await node.subscribe({
            sessionId: pending.sessionId,
            requests: () => pendingCommands,
            async view(delivery) {
              if (delivery.nodeIndex === 5) recovered.resolve(delivery);
            },
          });
          const first = await node.accept(resolved);
          await install(
            3,
            baseline.dispositionChainHash,
            [],
            [
              {
                nodeId,
                id: assignedA,
                identity: service.claims.identity,
                serviceName: service.serviceName,
                serviceVersion: 1,
                actorName: resolved.actorName,
                actorVersion: resolved.actorVersion,
                sessionName: resolved.sessionName,
                sessionId: resolved.sessionId,
                sessionIndex: resolved.sessionIndex,
                pushIndex: 1,
                commandName: resolved.commandName,
                contractVersion: resolved.contractVersion,
                payload: resolved.payload,
                serviceIndex: serviceRejection.serviceIndex,
                dispositionChainHash: serviceRejection.dispositionChainHash,
                outcome: serviceRejection.outcome,
              },
            ],
          );
          const allocation = await node.accept(pending);
          replay.interrupt = true;
          await install(
            4,
            foreign.dispositionChainHash,
            foreign.delta.upserted,
          );
          expect(storageRepairs).toBe(0);
          // 2 — Compare committed evidence with the rebuilt projection.
          const coverage = [
            {
              ...first,
              resolution: {
                id: assignedA,
                serviceIndex: 1,
                failure: privateFailure,
              },
            },
            { ...allocation, resolution: null },
          ];
          const durable = await node.snapshot({
            authoritative: true,
            pendingCommands,
          });
          expect(durable).toMatchObject({
            nodeIndex: 5,
            pushIndex: 2,
            outcomeIndex: 1,
            metadata: {
              serviceIndex: 4,
              dispositionChainHash: foreign.dispositionChainHash,
            },
            commandCoverage: coverage,
          });
          expect(
            durable.resources.find(row => row.id === 'cnt_shared')?.amount,
          ).toBe(20);
          const replacement = await recovered.promise;
          if (replacement._tag !== 'Snapshot') {
            throw new Error('Expected projection recovery');
          }
          expect(new Set(replacement.resources)).toEqual(
            new Set([
              {
                ...baselineResource,
                amount: 21,
                updatedAt: new Date(pending.stagingOutcome.completedAt),
              },
              ...seeded.slice(1),
            ]),
          );
          expect(replacement).toMatchObject({
            nodeIndex: 5,
            outcomeIndex: 1,
            commandCoverage: coverage,
          });
          expect(node.status().blockedWork).toBe(false);
          expect(replay.evaluations).toBe(4);
        });
      }),
  );
});

describe('Connected Node replay with partial Actor views', () => {
  const selectionV1 = makeModel({
    definition: defineModel({ name: 'selection', abbreviation: 'sel' }),
    version: 1,
    attributes: {
      counterId: modelRef({
        model: {
          name: counterV1.modelName,
          abbreviation: counterV1.abbreviation,
        },
        nullable: false,
        relation: 'counter',
        inverse: 'selections',
      }),
    },
    indexes: [],
  });
  const selection = {
    modelName: 'selection',
    version: 1,
    id: 'sel_current',
    counterId: 'cnt_shared',
    createdAt: baselineResource.createdAt,
    updatedAt: baselineResource.updatedAt,
  };
  const destination = { ...baselineResource, id: 'cnt_destination' };
  const move = {
    resourceId: 'sel_current',
    property: 'counterId',
    prevId: 'cnt_shared',
    nextId: 'cnt_destination',
  } as const;

  const moveModels = { counter: counterV1, selection: selectionV1 };
  const moveOperations = { move: selectionV1.operations.move };
  const selectCounter = {
    version: 1,
    payload: {},
    operations: moveOperations,
    program: Effect.fn('selectCounter')(function* (
      props: IContractProgramInput<object, typeof moveOperations>,
    ) {
      const { operations } = props;
      yield* operations.move(move);
    }),
  } as const;
  const aggregateDefinition = makeAggregateSessionDefinition<ISystem>()({
    identity: makeIdentity({ userId: primitives.text() }),
    ...aggregateSession,
    // An authored System name does not determine the Node's execution mode.
    systemName: 'standalone',
    models: moveModels,
    contracts: {
      selectCounter: makeContract({
        definition: defineAggregateContract('selectCounter'),
        ...selectCounter,
      }),
    },
  });
  const serviceDefinition = makeServiceSessionDefinition({
    identity: makeIdentity({ userId: primitives.text() }),
    ...serviceSession,
    models: moveModels,
    contracts: {
      selectCounter: makeContract({
        definition: defineServiceContract('selectCounter'),
        ...selectCounter,
      }),
    },
  });
  type IOptions = Omit<
    Parameters<typeof makeAggregateNodeOptimisticView>[0],
    'sessionDefinition'
  >;
  const moves = [
    {
      name: 'Aggregate',
      binding: aggregate,
      create: (options: IOptions) =>
        makeAggregateNodeOptimisticView({
          ...options,
          sessionDefinition: aggregateDefinition,
        }),
    },
    {
      name: 'Service',
      binding: service,
      create: (options: IOptions) =>
        makeServiceNodeOptimisticView({
          ...options,
          sessionDefinition: serviceDefinition,
        }),
    },
  ] as const;

  it.effect.each([...moves])(
    '$name keeps a predicted move when its destination leaves the selection',
    ({ binding, create }) =>
      Effect.gen(function* () {
        const statements: string[] = [];
        const context = yield* Effect.context<never>();
        const client = yield* Effect.promise(openMemory);
        const view = yield* Effect.promise<
          INodeOptimisticView<
            Extract<INodeStream['command'], { nodeId: string }>
          >
        >(() =>
          create({
            openMemory: async () => observeResources(client, statements),
            runSync: Effect.runSyncWith(context),
          }),
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => view.close()));
        const command = {
          ...original,
          ...binding,
          nodeId: 'node_one',
          nodeIndex: 1,
          pushIndex: 1,
          sessionIndex: 1,
          commandName: 'selectCounter',
          payload: '{}',
          stagingOutcome: { ...original.stagingOutcome, result: null },
        } as const;
        const selected = {
          ...selection,
          counterId: destination.id,
          updatedAt: new Date(command.stagingOutcome.completedAt),
        };
        // The current counter is outside the snapshot even though both models are selected.
        view.rebuild([destination, selection], []);
        statements.length = 0;
        expect(view.append(command)).toEqual({
          upserted: [selected],
          deleted: [],
        });

        const deleted = [{ modelName: 'counter', id: destination.id }];
        expect(view.reconcile([{ upserted: [], deleted }], new Set())).toEqual({
          upserted: [],
          deleted,
        });
        expect(unbounded(statements)).toEqual([]);
        expect(view.snapshot()).toEqual([selected]);

        // A cold reopen replays the original even if neither counter is visible.
        view.rebuild([selection], [command]);
        expect(view.snapshot()).toEqual([selected]);
        expect(
          view.reconcile([{ upserted: [destination], deleted: [] }], new Set()),
        ).toEqual({ upserted: [destination], deleted: [] });
      }),
  );
});
describe('Node unique label transfers', () => {
  const folder = defineModel({ name: 'folder', abbreviation: 'fld' });
  const folderV1 = makeModel({
    definition: folder,
    version: 1,
    attributes: { label: primitives.text() },
    indexes: [{ name: 'unique_label', columns: ['label'], unique: true }],
  });
  const a = {
    modelName: 'folder',
    version: 1,
    id: 'fld_a',
    label: 'A',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const b = { ...a, id: 'fld_b', label: 'B' };
  const stable = { ...a, id: 'fld_unchanged', label: 'Unchanged' };
  const labelsBaseline = { ...baseline, resources: [a, b, stable] };
  const transfer = {
    id: 'cmd_transfer',
    commandName: 'transfer',
    dispositionChainHash: '1'.repeat(64),
    failure: null,
    delta: {
      upserted: [
        { ...a, label: 'B' },
        { ...b, label: 'C' },
        { ...stable, updatedAt: new Date(1) },
      ],
      deleted: [],
    },
  } as const;

  const labels = { models: { folder: folderV1 }, contracts: {} };
  const collision = {
    ...transfer,
    id: 'cmd_collision',
    dispositionChainHash: '2'.repeat(64),
    delta: {
      upserted: [
        { ...a, label: 'Duplicate' },
        { ...b, label: 'Duplicate' },
      ],
      deleted: [],
    },
  } as const;
  const folders = [
    {
      name: 'Aggregate',
      open: openAggregate(
        makeAggregateSessionDefinition<ISystem>()({
          identity: makeIdentity({ userId: primitives.text() }),
          ...aggregateSession,
          ...labels,
        }),
      ),
      initial: { ...labelsBaseline, aggregateIndex: 0 },
      first: { ...transfer, aggregateIndex: 1 },
      second: { ...collision, aggregateIndex: 2 },
      index: 'aggregateIndex',
    },
    {
      name: 'Service',
      open: openService(
        makeServiceSessionDefinition({
          identity: makeIdentity({ userId: primitives.text() }),
          ...serviceSession,
          ...labels,
        }),
      ),
      initial: { ...labelsBaseline, serviceIndex: 0 },
      first: { ...transfer, serviceIndex: 1 },
      second: { ...collision, serviceIndex: 2 },
      index: 'serviceIndex',
    },
  ] as const;
  it.effect.each([...folders])(
    '$name transfers a label before its release and rolls back a later collision',
    setup =>
      Effect.gen(function* () {
        const { initial, index } = setup;
        const { node } = yield* setup.open;
        yield* Effect.promise(async () => {
          const attachment =
            node instanceof AggregateNode
              ? await seedPagedAggregateNode(node, initial.resources)
              : null;
          if (node instanceof LegacyServiceNode) {
            await node.initializeConnectedStorage();
          }
          await node.db
            .run(sql`CREATE TEMP TRIGGER preserve_folder BEFORE DELETE ON folder
              WHEN OLD.id = 'fld_unchanged' BEGIN SELECT RAISE(ABORT, 'Unchanged unique key'); END`);
          await node.db
            .run(sql`CREATE TEMP TRIGGER preserve_folder_id BEFORE UPDATE OF id ON folder
              BEGIN SELECT RAISE(ABORT, 'Unnecessary key rewrite'); END`);

          if (node instanceof LegacyServiceNode) {
            assert(setup.name === 'Service');
            await node.initializeBaseline(setup.initial);
          }
          const initialIndex = (await node.snapshot()).nodeIndex;
          const through = {
            aggregateIndex: 1,
            dispositionChainHash: transfer.dispositionChainHash,
          };
          if (node instanceof AggregateNode && attachment) {
            await node.receiveRange(attachment, {
              range: { from: genesis, through, delta: transfer.delta },
              view: aggregateCheckpointView(fixtureView, through),
              resolutions: [],
            });
          } else {
            assert(
              node instanceof LegacyServiceNode && setup.name === 'Service',
            );
            await node.receiveCommand(setup.first);
          }
          const durable = await node.snapshot({ authoritative: true });
          const projected = await node.snapshot();
          expect(durable).toMatchObject({
            nodeIndex: initialIndex + 1,
            metadata: {
              [index]: 1,
              dispositionChainHash: transfer.dispositionChainHash,
            },
          });
          expect(new Set(durable.resources)).toEqual(
            new Set(transfer.delta.upserted),
          );
          expect(new Set(projected.resources)).toEqual(
            new Set(durable.resources),
          );
          const next = {
            aggregateIndex: 2,
            dispositionChainHash: collision.dispositionChainHash,
          };
          let collisionAttempt: Promise<void>;
          if (node instanceof AggregateNode && attachment) {
            collisionAttempt = node.receiveRange(attachment, {
              range: { from: through, through: next, delta: collision.delta },
              view: aggregateCheckpointView(fixtureView, next),
              resolutions: [],
            });
          } else {
            assert(
              node instanceof LegacyServiceNode && setup.name === 'Service',
            );
            collisionAttempt = node.receiveCommand(setup.second);
          }
          await expect(collisionAttempt).rejects.toMatchObject({
            cause: {
              message: expect.stringContaining(
                'UNIQUE constraint failed: folder.label',
              ),
            },
          });
          const after = await node.snapshot({ authoritative: true });
          expect(after.metadata).toEqual(durable.metadata);
          expect(after.nodeIndex).toBe(initialIndex + 1);
          expect(after.resources).toEqual(durable.resources);
          expect((await node.snapshot()).resources).toEqual(
            projected.resources,
          );
        });
      }),
  );
});
