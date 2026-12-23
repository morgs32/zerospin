import { gt } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { hasNodeCommandFinal } from '../Node/hasNodeCommandFinal.ts';

import {
  serviceNodeTables,
  type IServiceNodeTables,
} from './serviceNodeTables.ts';

/** Only a contiguous original producer prefix with matching retained finals is resolved. */
export async function readServiceNodeOutcomeIndex(
  db: SqliteRemoteDatabase,
  nodeTables: IServiceNodeTables = serviceNodeTables,
  afterPushIndex = 0,
) {
  const serviceNodeCommands = nodeTables.commands;
  const submissions = await db
    .select({
      pushIndex: serviceNodeCommands.pushIndex,
      completed: hasNodeCommandFinal({
        journal: serviceNodeCommands,
        finalIndex: serviceNodeCommands.serviceIndex,
      }),
    })
    .from(serviceNodeCommands)
    .where(gt(serviceNodeCommands.pushIndex, afterPushIndex))
    .orderBy(serviceNodeCommands.pushIndex);
  let outcomeIndex = afterPushIndex;
  for (const submission of submissions) {
    if (submission.pushIndex !== outcomeIndex + 1 || !submission.completed) {
      break;
    }
    outcomeIndex = submission.pushIndex;
  }
  return outcomeIndex;
}
