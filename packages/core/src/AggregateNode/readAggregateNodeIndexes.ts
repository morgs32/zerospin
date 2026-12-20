import { max } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import {
  aggregateNodeTables,
  type IAggregateNodeTables,
} from './aggregateNodeTables.ts';

/** Retained append and original producer positions prove each generation's allocated maxima. */
export async function readAggregateNodeIndexes(
  db: SqliteRemoteDatabase,
  nodeTables: IAggregateNodeTables = aggregateNodeTables,
) {
  const aggregateNodeCommands = nodeTables.commands;
  // SQLite can use each maximum's own index when the queries are independent.
  const [tail] = await db
    .select({ nodeIndex: max(aggregateNodeCommands.nodeIndex) })
    .from(aggregateNodeCommands);
  const [producer] = await db
    .select({ pushIndex: max(aggregateNodeCommands.pushIndex) })
    .from(aggregateNodeCommands);
  return {
    nodeIndex: tail?.nodeIndex ?? 0,
    pushIndex: producer?.pushIndex ?? 0,
  };
}
