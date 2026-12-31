import { gt } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { hasNodeCommandFinal } from '../Node/hasNodeCommandFinal.ts';

import { readServiceExecution } from './readServiceNodeRecord.ts';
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
      id: serviceNodeCommands.id,
      failure: serviceNodeCommands.failure,
      executedServiceIndex: serviceNodeCommands.executedServiceIndex,
      executedDispositionChainHash:
        serviceNodeCommands.executedDispositionChainHash,
      disposition: serviceNodeCommands.disposition,
      result: serviceNodeCommands.result,
      finalizedAt: serviceNodeCommands.finalizedAt,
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
    const outcome = readServiceExecution(submission);
    if (
      submission.pushIndex !== outcomeIndex + 1 ||
      !submission.completed ||
      outcome === null
    ) {
      break;
    }
    outcomeIndex = submission.pushIndex;
  }
  return outcomeIndex;
}
