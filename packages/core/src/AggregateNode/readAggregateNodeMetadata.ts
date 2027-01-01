import { makeZerospinError } from '@zerospin/error';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import {
  aggregateNodeTables,
  type IAggregateNodeTables,
} from './aggregateNodeTables.ts';

export function isAggregateNodeCheckpointValid(
  metadata: Pick<
    IAggregateNodeTables['metadata']['$inferSelect'],
    'aggregateIndex' | 'dispositionChainHash'
  >,
) {
  return (
    (metadata.aggregateIndex === null &&
      metadata.dispositionChainHash === null) ||
    (metadata.aggregateIndex !== null &&
      metadata.dispositionChainHash !== null &&
      Number.isSafeInteger(metadata.aggregateIndex) &&
      metadata.aggregateIndex >= 0 &&
      /^[a-f0-9]{64}$/u.test(metadata.dispositionChainHash))
  );
}

/** Read the unique producer for recovery even when the derived checkpoint is damaged. */
export async function readAggregateNodeProducerMetadata(
  db: SqliteRemoteDatabase,
  nodeTables: IAggregateNodeTables = aggregateNodeTables,
) {
  const rows = await db.select().from(nodeTables.metadata).limit(2);
  if (rows.length > 1) throw makeZerospinError('node-metadata-ambiguous');
  const metadata = rows[0];
  if (metadata === undefined) throw makeZerospinError('node-metadata-missing');
  return metadata;
}

/** Require one producer row and either no baseline or one complete valid checkpoint. */
export async function readAggregateNodeMetadata(
  db: SqliteRemoteDatabase,
  nodeTables: IAggregateNodeTables = aggregateNodeTables,
) {
  const metadata = await readAggregateNodeProducerMetadata(db, nodeTables);
  if (!isAggregateNodeCheckpointValid(metadata)) {
    throw makeZerospinError('node-execution-checkpoint-invalid');
  }
  return metadata;
}
