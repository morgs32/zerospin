import { gt, isNotNull, max } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { hasNodeCommandFinal } from '../Node/hasNodeCommandFinal.ts';
import { nodeCommandIdSql } from '../Node/nodeCommandIdSql.ts';

import {
  aggregateNodeTables,
  type IAggregateNodeTables,
} from './aggregateNodeTables.ts';

/** Only a contiguous original producer prefix with matching retained finals is resolved. */
export async function readAggregateNodeOutcomeIndex(
  db: SqliteRemoteDatabase,
  nodeTables: IAggregateNodeTables = aggregateNodeTables,
  standaloneNodeId?: string,
  afterPushIndex = 0,
) {
  const aggregateNodeCommands = nodeTables.commands;
  if ('view' in nodeTables) {
    // Open and installation both verify a contiguous prefix of original pushes.
    const [last] = await db
      .select({ pushIndex: max(aggregateNodeCommands.pushIndex) })
      .from(aggregateNodeCommands)
      .where(isNotNull(aggregateNodeCommands.aggregateIndex));
    return last?.pushIndex ?? 0;
  }
  const submissions = await db
    .select({
      pushIndex: aggregateNodeCommands.pushIndex,
      completed: hasNodeCommandFinal({
        ...(standaloneNodeId && {
          originalIdExpression: nodeCommandIdSql(
            standaloneNodeId,
            aggregateNodeCommands,
          ),
        }),

        journal: aggregateNodeCommands,
        finalIndex: aggregateNodeCommands.aggregateIndex,
      }),
    })
    .from(aggregateNodeCommands)
    .where(gt(aggregateNodeCommands.pushIndex, afterPushIndex))
    .orderBy(aggregateNodeCommands.pushIndex);
  let outcomeIndex = afterPushIndex;
  for (const submission of submissions) {
    if (submission.pushIndex !== outcomeIndex + 1 || !submission.completed) {
      break;
    }
    outcomeIndex = submission.pushIndex;
  }
  return outcomeIndex;
}
