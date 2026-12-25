import type { IDatabaseDefinition } from '@zerospin/core/drizzle/types';
import { validateNodeStorageSchema } from '@zerospin/core/Node/validateNodeStorageSchema';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { makeNativeNodeDb } from './makeNativeNodeDb.ts';
import { nativeSqliteExists, openNativeSqlite } from './openNativeSqlite.ts';

export async function inspectNativeStorage(
  name: string,
  validate: (db: SqliteRemoteDatabase, version: number) => Promise<void> | void,
) {
  if (!nativeSqliteExists(name)) return false;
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
      return false;
    }
    await validate(db, version);
    return true;
  } finally {
    client.sqlite3.close(client.db);
  }
}

export async function preflightNativeReplica(
  fileKey: string,
  replica: IDatabaseDefinition,
  expectedVersion: number,
) {
  return inspectNativeStorage(`session_${fileKey}`, async (db, version) => {
    if (version !== expectedVersion) {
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
    const metadata = await db.values(
      sql`SELECT 1 FROM sessionMetadata LIMIT 2`,
    );
    if (metadata.length > 1) {
      throw makeZerospinError('session-metadata-ambiguous');
    }
    if (!metadata.length) {
      throw makeZerospinError('native-session-storage-reset-required');
    }
  });
}
