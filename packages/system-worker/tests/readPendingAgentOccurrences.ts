import { agentScheduleDbConfig } from '@zerospin/core/agent/agentScheduleDbConfig';
import type { IDb } from '@zerospin/core/drizzle/types';
import { asc, eq } from 'drizzle-orm';

export function readPendingAgentOccurrences(db: IDb) {
  const { agentDeadlines } = agentScheduleDbConfig.schema;
  const { commandName, resourceId, dueAt, consumed } = agentDeadlines;
  return db
    .select({ commandName, resourceId, dueAt })
    .from(agentDeadlines)
    .where(eq(consumed, false))
    .orderBy(asc(resourceId), asc(commandName))
    .all();
}
