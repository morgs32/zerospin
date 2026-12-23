import { makeZerospinError } from '@zerospin/error';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import type { IAggregateNodeTables } from '../AggregateNode/aggregateNodeTables.ts';
import type { IServiceNodeTables } from '../ServiceNode/serviceNodeTables.ts';

/** A single final can resolve only one push, whether the ID comes from admission or selected history. */
export async function bindNodeCommandIdTx(props: {
  db: SqliteRemoteDatabase;
  commands: IAggregateNodeTables['commands'] | IServiceNodeTables['commands'];
  nodeIndex: number;
  id: `cmd_${string}`;
  conflict: 'node-admission-conflict' | 'node-outcome-conflict';
}) {
  const { db, commands, nodeIndex, id, conflict } = props;
  const [bound] = await db
    .select({ nodeIndex: commands.nodeIndex })
    .from(commands)
    .where(and(isNotNull(commands.pushIndex), eq(commands.id, id)))
    .limit(1);
  if (bound) throw makeZerospinError(conflict);
  await db
    .update(commands)
    .set({ id })
    .where(eq(commands.nodeIndex, nodeIndex));
}
