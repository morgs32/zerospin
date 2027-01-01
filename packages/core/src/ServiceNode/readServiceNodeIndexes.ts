import { max } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import {
  serviceNodeTables,
  serviceView,
  type IServiceNodeTables,
} from './serviceNodeTables.ts';

/** Retained append and original producer positions prove each generation's allocated maxima. */
export async function readServiceNodeIndexes(
  db: SqliteRemoteDatabase,
  nodeTables: IServiceNodeTables = serviceNodeTables,
  paged = false,
) {
  const serviceNodeCommands = nodeTables.commands;
  // SQLite can use each maximum's own index when the queries are independent.
  const [tail] = await db
    .select({ nodeIndex: max(serviceNodeCommands.nodeIndex) })
    .from(serviceNodeCommands);
  const [producer] = await db
    .select({ pushIndex: max(serviceNodeCommands.pushIndex) })
    .from(serviceNodeCommands);
  const [view] = paged
    ? await db.select({ nodeIndex: serviceView.nodeIndex }).from(serviceView)
    : [];
  return {
    nodeIndex: Math.max(tail?.nodeIndex ?? 0, view?.nodeIndex ?? 0),
    pushIndex: producer?.pushIndex ?? 0,
  };
}
