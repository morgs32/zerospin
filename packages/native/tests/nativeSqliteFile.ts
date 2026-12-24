import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { onTestFinished } from 'vitest';

import { openMemory } from '../../../tests/support/openTestDb.ts';

/** Keep one real SQLite database across Native owner and replica reopenings. */
export async function nativeSqliteFile(): Promise<ISqliteClient> {
  const client = await openMemory();
  onTestFinished(() => {
    client.sqlite3.close(client.db);
  });
  return {
    ...client,
    sqlite3: {
      ...client.sqlite3,
      statements: (db, query) =>
        client.sqlite3.statements(db, query, { unscoped: true }),
      close: () => {},
    },
  };
}
