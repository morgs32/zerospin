import { makeAggregatePendingReader } from '@zerospin/browser/sessionReplica/makeAggregatePendingReader';
import { makeAggregateReplicaReceiver } from '@zerospin/browser/sessionReplica/makeAggregateReplicaReceiver';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import { makeAggregateSessionSpec } from '@zerospin/core/aggregateSession/make/makeAggregateSessionSpec';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { resolveSessionFailure } from '@zerospin/core/contracts/failureCodec';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import { MonotonicFactory } from '@zerospin/core/services/MonotonicFactory';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { makeTelemetryCollector, TelemetryCollector } from '@zerospin/logger';
import { CuidFactory, primitives } from '@zerospin/shapes';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';

import {
  allocation,
  incrementContract,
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

  actors: {},
  contracts: { increment },
});
const definition = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  ...member,
  aggregateName: release.name,
  aggregateVersion: release.version,
  models,
  contracts: { increment },
});
export const claims = {
  ...memberClaims,
  projection: {},
  aggregateId: 'account',
};
export const initial: Extract<IAggregateNodeDelivery, { _tag: 'Snapshot' }> = {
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
export const { identity, metadata, state } = initial;
export const command = {
  contractName: 'increment',
  contract: increment,
  payload: {},
};
export const final = {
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

export function openFixture() {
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
