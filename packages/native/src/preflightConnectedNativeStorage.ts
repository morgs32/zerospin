import { aggregateNodeDatabase } from '@zerospin/core/AggregateNode/aggregateNodeDatabase';
import { hasAggregateNodeCheckpoint } from '@zerospin/core/AggregateNode/hasAggregateNodeCheckpoint';
import { readAggregateNodeMetadata } from '@zerospin/core/AggregateNode/readAggregateNodeMetadata';
import { compileSqliteTableDefinition } from '@zerospin/core/drizzle/definition/compileSqliteTableDefinition';
import type { IDatabaseDefinition } from '@zerospin/core/drizzle/types';
import { makeNodeResourceTables } from '@zerospin/core/Node/makeNodeResourceTables';
import { assertFixedConnectedReadTables } from '@zerospin/core/Node/rebuildConnectedReadTables';
import type { INodeSessionModels } from '@zerospin/core/Node/types';
import { makeZerospinError } from '@zerospin/error';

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
  sessionDefinition: INodeSessionModels;
}) {
  const { key, fileKey, aggregateId, projection, replica, sessionDefinition } =
    props;
  const hasNode = await inspectNativeStorage(`node_${fileKey}`, async db => {
    await aggregateNodeDatabase.assertCurrentSchema(db);
    // Browser hosts can rebuild selected model tables. Native must refuse drift before opening for writes.
    const tables = Object.values(makeNodeResourceTables(sessionDefinition)).map(
      table => compileSqliteTableDefinition(table),
    );
    const metadata = await readAggregateNodeMetadata(db);
    if (metadata.sessionKey !== key || metadata.aggregateId !== aggregateId) {
      throw makeZerospinError('node-storage-identity-mismatch');
    }
    const ready = hasAggregateNodeCheckpoint(metadata);
    if (projection === undefined && ready) {
      throw makeZerospinError('native-session-storage-reset-required');
    }
    await assertFixedConnectedReadTables(
      db,
      tables,
      sessionDefinition.models,
      ready ? projection : undefined,
    );
  });
  const hasReplica = await preflightNativeReplica(
    fileKey,
    replica,
    connectedNativeReplicaVersion,
  );
  if (!hasNode && (projection !== undefined || hasReplica)) {
    throw makeZerospinError('native-session-storage-reset-required');
  }
}
