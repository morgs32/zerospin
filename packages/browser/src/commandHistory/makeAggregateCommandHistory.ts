import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { desc, isNull } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { makeCommandHistory } from './makeCommandHistory.ts';
import { stagedEntry } from './stagedEntry.ts';
import type { IHistoryConnection, IHistoryStore } from './types.ts';

export function makeAggregateCommandHistory(
  session: {
    store: IHistoryStore;
    sessionDefinition: IAggregateSessionDefinition;
  },
  connection: () => IHistoryConnection | undefined,
) {
  const { store, sessionDefinition } = session;
  const { aggregateVersion } = sessionDefinition;
  const { schema, tables } = aggregateSessionRepoDbConfig;
  return makeCommandHistory({
    store,
    connection,
    staged({ db, sessionId }) {
      const rows = db
        .select()
        .from(schema.commands)
        .where(isNull(schema.commands.aggregateIndex))
        .orderBy(desc(schema.commands.sessionIndex))
        .all();
      return rows.map(row => {
        const command = Effect.runSync(tables.commands.decodeRow(row));
        return {
          ...stagedEntry(sessionDefinition, sessionId, command),
          aggregateVersion,
          aggregateIndex: null,
        };
      });
    },
  });
}
