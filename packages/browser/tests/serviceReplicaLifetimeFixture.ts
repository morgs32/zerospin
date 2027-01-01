import { makeSessionLifecycle } from '@zerospin/browser/makeSessionLifecycle';
import { makeServiceReplicaReceiver } from '@zerospin/browser/sessionReplica/makeServiceReplicaReceiver';
import { type IStagedCommandRecovery } from '@zerospin/browser/stagedCommandJournal/recoverStagedCommands';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import type { IServiceNodeDelivery } from '@zerospin/core/Node/types';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import type { ServiceNodeCommandSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import { makeServiceSession } from '@zerospin/core/serviceSession/make/makeServiceSession';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLockKey } from '@zerospin/core/serviceSession/make/makeServiceSessionLockKey';
import { makeServiceSessionSpec } from '@zerospin/core/serviceSession/make/makeServiceSessionSpec';
import { serviceSessionRepoTables } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { recognizeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';

import {
  allocation,
  memberClaims as claims,
  incrementContract,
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
  actors: {},
  contracts: { increment },
});
const definition = makeServiceSessionDefinition({
  identity: makeIdentity({ userId: primitives.text() }),
  ...member,
  serviceName: release.name,
  serviceVersion: release.version,
  models,
  contracts: { increment },
});
export const initial: Extract<IServiceNodeDelivery, { _tag: 'Snapshot' }> = {
  ...snapshot,
  identity: {
    ...snapshot.identity,
    serviceName: release.name,
    serviceVersion: release.version,
    claims: structuredClone(claims),
  },
  metadata: { ...snapshot.metadata, serviceIndex: 0 },
};
export const { identity, metadata, state } = initial;
export const command = {
  sessionId,
  definition,
  contract: increment,
  payload: {},
  claims,
};
export const final = {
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
export type IResolution = NonNullable<
  IServiceNodeDelivery['commandCoverage'][number]['resolution']
>;

export function openFixture(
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
