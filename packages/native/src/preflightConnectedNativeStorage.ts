import {
  aggregateNodeBaselineVersion,
  aggregateNodeDatabase,
  pagedAggregateNodeDatabase,
} from '@zerospin/core/AggregateNode/aggregateNodeDatabase';
import { aggregateView } from '@zerospin/core/AggregateNode/aggregateNodeTables';
import {
  readAggregateNodeMetadata,
  readAggregateNodeProducerMetadata,
} from '@zerospin/core/AggregateNode/readAggregateNodeMetadata';
import type { IAggregateNodeDefinition } from '@zerospin/core/AggregateNode/types';
import { compileSqliteTableDefinition } from '@zerospin/core/drizzle/definition/compileSqliteTableDefinition';
import type { IDatabaseDefinition } from '@zerospin/core/drizzle/types';
import { canonicalSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { makeNodeResourceTables } from '@zerospin/core/Node/makeNodeResourceTables';
import {
  assertFixedConnectedReadTables,
  connectedReadDeclarations,
} from '@zerospin/core/Node/rebuildConnectedReadTables';
import type { INodeSessionModels } from '@zerospin/core/Node/types';
import { validateNodeStorageSchema } from '@zerospin/core/Node/validateNodeStorageSchema';
import { makeZerospinError } from '@zerospin/error';
import { isEqual } from 'es-toolkit';

import {
  inspectNativeStorage,
  preflightNativeReplica,
} from './inspectNativeStorage.ts';

export const connectedNativeReplicaVersion = 12;

/** Swift enables WAL on writable opens. Inspect both files under the directory lease first. */
export async function preflightConnectedNativeStorage(props: {
  key: string;
  fileKey: string;
  aggregateId: string;
  projection: Readonly<Record<string, string>> | undefined;
  replica: IDatabaseDefinition;
  lock: IAggregateNodeDefinition['lock'];
  sessionDefinition: INodeSessionModels;
}) {
  const { key, fileKey, aggregateId, projection, replica, sessionDefinition } =
    props;
  const hasNode = await inspectNativeStorage(
    `node_${fileKey}`,
    async (db, version) => {
      const legacyLayout = version === aggregateNodeBaselineVersion;
      const database = legacyLayout
        ? aggregateNodeDatabase
        : pagedAggregateNodeDatabase;
      await database.assertCurrentSchema(db);
      // Native checks both physical files before opening them for writes.
      const tables = Object.values(
        makeNodeResourceTables(sessionDefinition),
      ).map(table => compileSqliteTableDefinition(table));
      // The paged Node can replace a damaged derived checkpoint after authenticating.
      const metadata = await (legacyLayout
        ? readAggregateNodeMetadata(db)
        : readAggregateNodeProducerMetadata(db));
      if (metadata.sessionKey !== key || metadata.aggregateId !== aggregateId) {
        throw makeZerospinError('node-storage-identity-mismatch');
      }
      const hasStoredProgress =
        metadata.aggregateIndex !== null ||
        metadata.dispositionChainHash !== null;
      if (projection === undefined && hasStoredProgress) {
        throw makeZerospinError('native-session-storage-reset-required');
      }
      if (legacyLayout) {
        await assertFixedConnectedReadTables(
          db,
          tables,
          sessionDefinition.models,
          hasStoredProgress ? projection : undefined,
        );
        return;
      }
      const rows = await db.select().from(aggregateView).limit(2);
      const [view] = rows;
      if (
        rows.length !== 1 ||
        !view ||
        view.slot !== 1 ||
        view.nodeId !== metadata.nodeId ||
        !Number.isSafeInteger(view.nodeIndex) ||
        view.nodeIndex < 0 ||
        (view.view !== null && !/^(?:[a-f0-9]{64}){1,2}$/u.test(view.view)) ||
        !isEqual(view.sessionLock, props.lock)
      ) {
        throw makeZerospinError('node-storage-identity-mismatch');
      }
      const declarations = canonicalSessionIdentity({
        tables: connectedReadDeclarations(tables, sessionDefinition.models),
        projection,
      });
      if (view.declarations !== null && view.declarations !== declarations) {
        throw makeZerospinError('node-storage-upgrade-schema-mismatch');
      }
      await validateNodeStorageSchema(db, tables, { allowOtherTables: true });
    },
  );
  const hasReplica = await preflightNativeReplica(
    fileKey,
    replica,
    connectedNativeReplicaVersion,
  );
  if (!hasNode && (projection !== undefined || hasReplica)) {
    throw makeZerospinError('native-session-storage-reset-required');
  }
}
