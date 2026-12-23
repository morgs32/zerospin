import { aggregateNodeDatabase } from '@zerospin/core/AggregateNode/aggregateNodeDatabase';
import type { IDatabaseDefinition } from '@zerospin/core/drizzle/types';
import { validateNodeStorageSchema } from '@zerospin/core/Node/validateNodeStorageSchema';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { makeNativeNodeDb } from './makeNativeNodeDb.ts';
import { nativeSqliteExists, openNativeSqlite } from './openNativeSqlite.ts';

export const connectedNativeReplicaVersion = 12;

/** Swift enables WAL on writable opens. Inspect both files under the directory lease first. */
export async function preflightConnectedNativeStorage(
  key: string,
  replica: IDatabaseDefinition,
) {
  async function inspect(
    name: string,
    validate: (
      db: SqliteRemoteDatabase,
      version: number,
    ) => Promise<void> | void,
  ) {
    if (!nativeSqliteExists(name)) return;
    const client = openNativeSqlite(name, { readOnly: true });
    try {
      const db = makeNativeNodeDb(client);
      const [row] = await db.values<[number]>(sql`PRAGMA user_version`);
      const version = row?.[0] ?? 0;
      if (
        version === 0 &&
        !(await db.get(
          sql`SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1`,
        ))
      ) {
        return;
      }
      await validate(db, version);
    } finally {
      client.sqlite3.close(client.db);
    }
  }

  await inspect(`node_${key}`, db =>
    aggregateNodeDatabase.assertCurrentSchema(db),
  );
  await inspect(`session_${key}`, async (db, version) => {
    if (version !== connectedNativeReplicaVersion) {
      throw makeZerospinError('native-session-storage-reset-required');
    }
    try {
      await validateNodeStorageSchema(db, replica.provisioning);
    } catch (cause) {
      throw makeZerospinError({
        code: 'native-session-storage-reset-required',
        message:
          cause instanceof Error
            ? cause.message
            : 'Native replica schema differs from its declaration',
      });
    }
  });
}
