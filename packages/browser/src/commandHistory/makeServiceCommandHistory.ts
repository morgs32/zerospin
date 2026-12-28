import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import type { IServiceSessionDefinition } from '@zerospin/core/serviceSession/types';
import { desc, isNull } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { makeCommandHistory } from './makeCommandHistory.ts';
import { stagedEntry } from './stagedEntry.ts';
import type { IHistoryConnection, IHistoryStore } from './types.ts';

export function makeServiceCommandHistory(
  session: {
    store: IHistoryStore;
    sessionDefinition: IServiceSessionDefinition;
  },
  connection: () => IHistoryConnection | undefined,
) {
  const { store, sessionDefinition } = session;
  const { serviceVersion } = sessionDefinition;
  const { schema, tables } = serviceSessionRepoDbConfig;
  return makeCommandHistory({
    store,
    connection,
    staged({ db, sessionId }) {
      const rows = db
        .select()
        .from(schema.commands)
        .where(isNull(schema.commands.serviceIndex))
        .orderBy(desc(schema.commands.sessionIndex))
        .all();
      return rows.map(row => {
        const command = Effect.runSync(tables.commands.decodeRow(row));
        return {
          ...stagedEntry(sessionDefinition, sessionId, command),
          serviceVersion,
          serviceIndex: null,
        };
      });
    },
  });
}
