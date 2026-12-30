import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import {
  aggregateNodeCommands,
  aggregateNodeMetadata,
} from '@zerospin/core/AggregateNode/aggregateNodeTables';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import type { ISqliteDrizzleDb } from '@zerospin/core/drizzle/types';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import {
  serviceNodeCommands,
  serviceNodeMetadata,
} from '@zerospin/core/ServiceNode/serviceNodeTables';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { CuidFactory, primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  openMemory,
  openTestDb,
} from '../../../../../tests/support/openTestDb.ts';
import { nodeDb, openReplica } from '../../nodeDb.ts';

import { baselineResource, counterV1, models } from './counter.ts';

export const first = { ...baselineResource, id: 'cnt_first' } as const;
export const second = { ...baselineResource, id: 'cnt_second' } as const;
export const sessionId = 'sesn_origin' as const;
export const withIds = Effect.provideService(CuidFactory, () =>
  Effect.succeed('pair'),
);

const projection = {
  counter: { model: counterV1, fields: ['createdAt', 'updatedAt', 'amount'] },
} as const;
const operations = { update: counterV1.operations.update };
// A missing second counter must undo the first write on both sides of the handoff.
const incrementPair = {
  version: 1,
  payload: {},
  result: Schema.Number,
  models: projection,
  operations,
  program: Effect.fn('incrementPair.program')(function* (
    props: IContractProgramInput<
      { db: IContractReadDb<IProjectedReadModels<typeof projection>> },
      typeof operations
    >,
  ) {
    const { db, operations } = props;
    const row = yield* db.findFirst(counterV1, {
      where: { id: { eq: first.id } },
    });
    if (!row) throw new Error('Missing first counter');
    yield* operations.update({
      resourceId: first.id,
      attributes: { amount: row.amount + 1 },
    });
    yield* operations.update({
      resourceId: second.id,
      attributes: { amount: 9 },
    });
    return row.amount + 1;
  }),
} as const;
const actor = {
  systemName: 'pair',
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'pair',
};
const connection = {
  ...actor,
  apiUrl: 'https://pair.example',
  publishableKey: 'pub_pair',
  definitionHash: 'pair',
};
const baseline = {
  dispositionChainHash: '0'.repeat(64),
  resolvedThrough: 0,
  resources: [first, second],
};
const aggregateIncrement = makeContract({
  definition: defineAggregateContract('incrementPair'),
  ...incrementPair,
});
const serviceIncrement = makeContract({
  definition: defineServiceContract('incrementPair'),
  ...incrementPair,
});
const aggregate = makeAggregate({
  definition: defineAggregate({ name: 'pair' }),
  version: 1,
  models,
  actors: {
    system: makeActor({
      definition: defineAggregateActor({ name: 'system' }),
      version: 1,
      db: makeQueryDbVersion({ models }),
      selections: {},
      contracts: { incrementPair: aggregateIncrement },
    }),
  },
});
const service = makeService({
  definition: defineService({ name: 'pair' }),
  version: 1,
  models,
  actors: {
    system: makeActor({
      definition: defineServiceActor({ name: 'system' }),
      version: 1,
      db: makeQueryDbVersion({ models }),
      selections: {},
      contracts: { incrementPair: serviceIncrement },
    }),
  },
});
const aggregateAddress = {
  aggregateName: aggregate.name,
  aggregateVersion: aggregate.version,
};
const serviceAddress = {
  serviceName: service.name,
  serviceVersion: service.version,
};
const aggregateDefinition = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  ...actor,
  ...aggregateAddress,
  models,
  contracts: aggregate.actors.system.contracts,
});
const serviceDefinition = makeServiceSessionDefinition({
  identity: makeIdentity({ userId: primitives.text() }),
  ...actor,
  ...serviceAddress,
  models,
  contracts: service.actors.system.contracts,
});

function readCounters(db: ISqliteDrizzleDb) {
  const table = counterV1.drizzleSchema;
  return db.select().from(table).orderBy(table.id).all();
}

const storage = Effect.gen(function* () {
  const opened = yield* openTestDb({});
  const client = yield* Effect.promise(openMemory);
  const scratch = makeSqliteDrizzle(client, makeResourceDbConfig({ models }));
  const context = yield* Effect.context<never>();
  return {
    db: nodeDb(opened.db.$client),
    readProjection: () => readCounters(scratch),
    view: {
      openMemory: () => Promise.resolve(client),
      runSync: Effect.runSyncWith(context),
    },
  };
});

export const openAggregatePair = Effect.gen(function* () {
  const definition = aggregateDefinition;
  const identity = {
    ...connection,
    ...aggregateAddress,
    aggregateId: 'pair',
    claims: {
      aggregateId: 'pair',
      identity: { userId: 'member' },
      projection: {},
      identityBindings: {},
    },
  };
  const { db, readProjection, view } = yield* storage;
  const projection = yield* Effect.promise(() =>
    makeAggregateNodeOptimisticView({ ...view, sessionDefinition: definition }),
  );
  const node = new AggregateNode(
    db,
    { identity, lock: makeAggregateSessionLock(definition) },
    projection,
    definition,
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
  yield* Effect.promise(() => node.initialize());
  yield* Effect.promise(() =>
    node.initializeBaseline({ ...baseline, aggregateIndex: 0 }),
  );
  const readNode = async () => ({
    commands: await db
      .select()
      .from(aggregateNodeCommands)
      .orderBy(aggregateNodeCommands.nodeIndex),
    metadata: await db.select().from(aggregateNodeMetadata),
    resources: await db
      .select()
      .from(counterV1.drizzleSchema)
      .orderBy(counterV1.drizzleSchema.id),
  });
  return { node, definition, readNode, readProjection };
});

export const openAggregateOrigin = Effect.gen(function* () {
  const pair = yield* openAggregatePair;
  const { node, definition } = pair;
  const db = yield* openReplica(models, aggregateSessionRepoDbConfig.tables);
  const replica = { db, definition, sessionId };
  const initial = {
    ...(yield* Effect.promise(() => node.snapshot())),
    _tag: 'Snapshot',
    generation: 0,
  } as const;
  const installed = yield* installAggregateNodeView({
    ...replica,
    delivery: initial,
  });
  const initialized = yield* makeInitializedAggregateSession({
    sessionDefinition: definition,
    db,
    admitted: { ...initial.identity, sessionId },
  });
  const incrementPair = {
    initialized,
    contractName: 'incrementPair',
    contract: aggregateIncrement,
  };
  const { commands, sessionMetadata } = aggregateSessionRepoDbConfig.schema;
  const readReplica = () => ({
    commands: db.select().from(commands).orderBy(commands.sessionIndex).all(),
    metadata: db.select().from(sessionMetadata).all(),
    resources: readCounters(db),
  });
  return { ...pair, replica, incrementPair, initial, installed, readReplica };
});

export const openServicePair = Effect.gen(function* () {
  const definition = serviceDefinition;
  const identity = {
    ...connection,
    ...serviceAddress,
    claims: { identity: { userId: 'member' }, identityBindings: {} },
  };
  const { db, readProjection, view } = yield* storage;
  const projection = yield* Effect.promise(() =>
    makeServiceNodeOptimisticView({ ...view, sessionDefinition: definition }),
  );
  const node = new ServiceNode(
    db,
    { identity, lock: makeServiceSessionLock(definition) },
    projection,
    definition,
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
  yield* Effect.promise(() => node.initialize());
  yield* Effect.promise(() =>
    node.initializeBaseline({ ...baseline, serviceIndex: 0 }),
  );
  const readNode = async () => ({
    commands: await db
      .select()
      .from(serviceNodeCommands)
      .orderBy(serviceNodeCommands.nodeIndex),
    metadata: await db.select().from(serviceNodeMetadata),
    resources: await db
      .select()
      .from(counterV1.drizzleSchema)
      .orderBy(counterV1.drizzleSchema.id),
  });
  return { node, definition, readNode, readProjection };
});

export const openServiceOrigin = Effect.gen(function* () {
  const pair = yield* openServicePair;
  const { node, definition } = pair;
  const db = yield* openReplica(models, serviceSessionRepoDbConfig.tables);
  const replica = { db, definition, sessionId };
  const initial = {
    ...(yield* Effect.promise(() => node.snapshot())),
    _tag: 'Snapshot',
    generation: 0,
  } as const;
  const installed = yield* installServiceNodeView({
    ...replica,
    delivery: initial,
  });

  const incrementPair = {
    ...replica,
    claims: initial.identity.claims,
    contract: serviceIncrement,
  };
  const { commands, serviceSessionMetadata } =
    serviceSessionRepoDbConfig.schema;
  const readReplica = () => ({
    commands: db.select().from(commands).orderBy(commands.sessionIndex).all(),
    metadata: db.select().from(serviceSessionMetadata).all(),
    resources: readCounters(db),
  });
  return { ...pair, replica, incrementPair, initial, installed, readReplica };
});
