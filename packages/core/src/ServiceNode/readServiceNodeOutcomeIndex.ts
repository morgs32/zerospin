import { isNotNull, max } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { serviceNodeTables } from './serviceNodeTables.ts';

/** Private execution outcomes refer directly to the original producer rows. */
export async function readPagedServiceOutcomeIndex(db: SqliteRemoteDatabase) {
  const { commands } = serviceNodeTables;
  // Open and installation both verify the complete, contiguous execution prefix.
  const [tail] = await db
    .select({ pushIndex: max(commands.pushIndex) })
    .from(commands)
    .where(isNotNull(commands.executedServiceIndex));
  return tail?.pushIndex ?? 0;
}
