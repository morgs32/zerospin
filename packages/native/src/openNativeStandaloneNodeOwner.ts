import { encodeStandaloneClaims } from '@zerospin/browser/StandaloneNode/standaloneIdentity';
import {
  standaloneNodeTables,
  standaloneNodeVersion,
} from '@zerospin/core/AggregateNode/AggregateNodeStorage';
import { hasAggregateNodeCheckpoint } from '@zerospin/core/AggregateNode/hasAggregateNodeCheckpoint';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { makeAggregateSessionSpec } from '@zerospin/core/aggregateSession/make/makeAggregateSessionSpec';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import {
  GENESIS_EXECUTED_PREIMAGE,
  hashDispositionChain,
} from '@zerospin/core/contracts/dispositionChainHash';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { assertNodePayloadBinding } from '@zerospin/core/Node/assertNodeCommandPayload';
import { hashNodeValue, sessionKey } from '@zerospin/core/Node/sessionKey';
import { validateNodeStorageSchema } from '@zerospin/core/Node/validateNodeStorageSchema';
import { makeStandaloneContractReads } from '@zerospin/core/StandaloneNode/makeStandaloneContractReads';
import { StandaloneAggregateNode } from '@zerospin/core/StandaloneNode/StandaloneAggregateNode';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import {
  inspectNativeStorage,
  preflightNativeReplica,
} from './inspectNativeStorage.ts';
import { makeNativeNodeDb } from './makeNativeNodeDb.ts';
import { openNativeSqlite } from './openNativeSqlite.ts';

/** Open the only local owner in the directory already leased by Swift. */
export const openNativeStandaloneNodeOwner = Effect.fn(
  'openNativeStandaloneNodeOwner',
)(function* (props: {
  sessionDefinition: IAggregateSessionDefinition;
  aggregateId: string;
  identity: Readonly<Record<string, unknown>>;
}) {
  const { sessionDefinition, aggregateId, identity } = props;
  const { claims, encoded } = encodeStandaloneClaims(sessionDefinition, {
    aggregateId,
    identity,
    identityBindings: sessionDefinition.identityBindings,
    projection: {},
  });
  const { aggregateSessionLock: lock } =
    makeAggregateSessionSpec(sessionDefinition);
  const definition = {
    identity: {
      apiUrl: '',
      publishableKey: '',
      systemName: sessionDefinition.systemName,
      aggregateName: sessionDefinition.aggregateName,
      aggregateVersion: sessionDefinition.aggregateVersion,
      aggregateId,
      actorName: sessionDefinition.actorName,
      actorVersion: sessionDefinition.actorVersion,
      sessionName: sessionDefinition.sessionName,
      claims: encoded,
      definitionHash: yield* Effect.promise(() => hashNodeValue(lock)),
    },
    lock,
  };
  const key = yield* Effect.promise(() => sessionKey(definition.identity));
  const models = sessionDefinition.models;
  const resourcesConfig = makeResourceDbConfig(sessionDefinition);
  const replicaDbConfig = makeResourceDbConfig({
    models,
    serviceModels: sessionDefinition.serviceModels,
    otherTables: aggregateSessionRepoDbConfig.tables,
  });
  const hasNode = yield* Effect.promise(() =>
    inspectNativeStorage('standalone_node', async (db, version) => {
      if (version !== standaloneNodeVersion) {
        throw makeZerospinError('node-storage-reset-required');
      }
      await validateNodeStorageSchema(
        db,
        standaloneNodeTables(resourcesConfig.definition.provisioning),
      );
    }),
  );
  const storageVersion = 11;
  const hasReplica = yield* Effect.promise(() =>
    preflightNativeReplica(key, replicaDbConfig.definition, storageVersion),
  );
  if (!hasNode && hasReplica) {
    return yield* makeZerospinError('native-session-storage-reset-required');
  }
  // The file name stays fixed so a changed binding meets the retained identity check.
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => openNativeSqlite('standalone_node')),
    owned => Effect.sync(() => owned.sqlite3.close(owned.db)),
  );
  const db = makeNativeNodeDb(client);
  const resources = makeSqliteDrizzle(client, resourcesConfig);
  const node = new StandaloneAggregateNode(db, definition, sessionDefinition, {
    storageKey: key,
    withContractReads: makeStandaloneContractReads({
      resources,
      sessionDefinition,
    }),
    validate: async command => {
      if (!isEqual(command.claims, encoded)) {
        throw makeZerospinError('node-command-identity-mismatch');
      }
      assertNodePayloadBinding(command, encoded, lock.identityBindings);
    },
  });
  yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
  yield* Effect.promise(() => node.initialize());
  yield* Effect.promise(() => node.assertStandaloneRetainedCommands());
  const initial = yield* Effect.promise(() => node.snapshot());
  if (!hasAggregateNodeCheckpoint(initial.metadata)) {
    const dispositionChainHash = yield* Effect.promise(() =>
      hashDispositionChain(GENESIS_EXECUTED_PREIMAGE),
    );
    yield* Effect.promise(() =>
      node.initializeBaseline({
        resources: [],
        aggregateIndex: 0,
        dispositionChainHash,
        resolvedThrough: 0,
      }),
    );
  }
  return {
    node,
    key,
    fileKey: key,
    replicaDbConfig,
    storageVersion,
    claims,
    definition,
    nodeId: initial.metadata.nodeId,
  };
});
