import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { onTestFinished } from 'vitest';

import { openMemory } from '../../../tests/support/openTestDb.ts';

const SQLITE_DESERIALIZE_FREEONCLOSE = 1;
const SQLITE_DESERIALIZE_RESIZEABLE = 2;

/** Keep one real SQLite database across Native owner and replica reopenings. */
export async function nativeSqliteFile(backup?: Uint8Array) {
  const client = await openMemory();
  onTestFinished(() => {
    client.sqlite3.close(client.db);
  });
  if (backup) {
    // Let SQLite own and resize the restored image as the Session keeps writing.
    const result = client.sqlite3.deserialize(
      client.db,
      'main',
      backup,
      backup.length,
      backup.length,
      SQLITE_DESERIALIZE_FREEONCLOSE | SQLITE_DESERIALIZE_RESIZEABLE,
    );
    if (result !== 0) throw new Error('Failed to restore Native SQLite backup');
  }
  return {
    ...client,
    sqlite3: {
      ...client.sqlite3,
      statements: (db, query) =>
        client.sqlite3.statements(db, query, { unscoped: true }),
      close: () => {},
    },
  } satisfies ISqliteClient;
}
