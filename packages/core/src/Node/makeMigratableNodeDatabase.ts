import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { compileSqliteTableDefinition } from '../drizzle/definition/compileSqliteTableDefinition.ts';

import {
  prepareNodeMigrationHistory,
  type INodeStorageMigration,
} from './nodeMigrationHistory.ts';
import {
  nodeMigrationLedger,
  provisionNodeMigrationLedger,
  readNodeMigrationState,
} from './nodeMigrationLedger.ts';
import { validateNodeStorageSchema } from './validateNodeStorageSchema.ts';

/** Declare the current durable tables and the ordered changes to an existing producer's file. */
export function makeMigratableNodeDatabase(props: {
  baselineVersion: number;
  tables: readonly SQLiteTable[];
  publishedBaselineTables?: readonly SQLiteTable[];
  migrations: readonly INodeStorageMigration[];
}) {
  const current = props.tables.map(table =>
    compileSqliteTableDefinition(table),
  );
  const baseline = props.publishedBaselineTables?.map(table =>
    compileSqliteTableDefinition(table),
  );
  let prepared: ReturnType<typeof prepareNodeMigrationHistory> | undefined;
  const history = () => (prepared ??= prepareNodeMigrationHistory(props));
  const verifyCurrentTables = (db: SqliteRemoteDatabase) =>
    validateNodeStorageSchema(db, current, { allowOtherTables: true });
  return {
    async assertCurrentSchema(db: SqliteRemoteDatabase) {
      const state = await readNodeMigrationState(db, {
        history: await history(),
      });
      if (!state || state.pending.length !== 0) {
        throw makeZerospinError('node-storage-upgrade-history-invalid');
      }
      await verifyCurrentTables(db);
    },
    /*
     * AggregateNode and ServiceNode open the command store before rebuilding views.
     * 1. Keep rebuildable table names separate from durable command storage.
     * 2. Verify the existing producer or provision a new one under the lease.
     * 3. Commit each pending step with its ledger entry and SQLite version.
     */
    async initializeSchema(
      db: SqliteRemoteDatabase,
      options: {
        transaction<A>(work: () => Promise<A>): Promise<A>;
        create: boolean;
        readTables?: readonly { name: string }[];
        verifyBinding(): Promise<void>;
        initializeProducer(): Promise<void>;
        /** Verify producer facts before DDL and carry them into the same migration transaction. */
        prepareMigration?(version: number): Promise<() => Promise<void>>;
      },
    ) {
      // 1 — A later cache rebuild can drop and recreate every read table.
      if (
        options.readTables?.some(read =>
          current.some(
            durable => durable.name.toLowerCase() === read.name.toLowerCase(),
          ),
        )
      ) {
        throw makeZerospinError('node-storage-upgrade-schema-mismatch');
      }
      const migrations = await history();

      // 2 — A newer or unrecognized file may hold unsent work. Only initialize
      // a missing store when the caller has authorized creation.
      // The owning Node holds the exclusive lease across these transactions.
      const state = await options.transaction(async () => {
        const [version] = await db.values<[number]>(sql`PRAGMA user_version`);
        if (
          version !== undefined &&
          version[0] > migrations.at(-1)!.toVersion
        ) {
          throw makeZerospinError('node-storage-upgrade-newer');
        }
        if (version && version[0] > 0 && version[0] < props.baselineVersion) {
          throw makeZerospinError('node-storage-upgrade-history-invalid');
        }
        const stored = await readNodeMigrationState(db, {
          history: migrations,
        });
        if (stored !== undefined) {
          await options.verifyBinding();
          // A table rewrite must never turn a command waiting on an upload into
          // an immediately pushable original. Check before the first SQL step.
          const [upload] = await db.values(
            sql`SELECT 1 FROM pragma_table_info('commands') WHERE name = 'requiredUpload'`,
          );
          if (upload) {
            const [pending] = await db.values(
              sql`SELECT 1 FROM commands WHERE pushIndex IS NOT NULL AND requiredUpload IS NOT NULL LIMIT 1`,
            );
            if (pending) {
              throw makeZerospinError({
                code: 'node-storage-upgrade-upload-pending',
                message:
                  'A stored command still needs an upload. Use a runtime that supports this storage format to complete the upload and submit the original.',
              });
            }
          }
          if (stored.pending.length === 0) {
            await verifyCurrentTables(db);
          } else if (baseline && stored.version === props.baselineVersion) {
            await validateNodeStorageSchema(db, baseline, {
              allowOtherTables: true,
            });
          }
          return stored;
        }
        if (!options.create) throw makeZerospinError('node-storage-missing');
        for (const table of current) {
          await db.run(sql.raw(table.createTable));
          for (const index of table.indexes) await db.run(sql.raw(index.sql));
        }
        await options.initializeProducer();
        await provisionNodeMigrationLedger(db, migrations);
        await verifyCurrentTables(db);
        return undefined;
      });

      // 3 — A compatible reader can resume from the last committed step offline.
      // These SQL changes must preserve pending inputs and producer progress.
      for (const migration of state?.pending ?? []) {
        await options.transaction(async () => {
          const retain = await options.prepareMigration?.(
            migration.fromVersion,
          );
          for (const statement of migration.sql) {
            try {
              await db.run(sql.raw(statement));
            } catch (error) {
              throw ensureZerospinError({
                code: 'node-storage-upgrade-migration-failed',
                error,
              });
            }
          }
          await retain?.();
          if (migration === migrations.at(-1)) await verifyCurrentTables(db);
          await db.insert(nodeMigrationLedger).values({
            migrationId: migration.id,
            definitionChecksum: migration.checksum,
          });
          await db.run(sql.raw(`PRAGMA user_version = ${migration.toVersion}`));
          // SQL cannot rewrite an earlier stamp and still commit as the next step.
          await readNodeMigrationState(db, { history: migrations });
        });
      }
      return { created: state === undefined };
    },
  };
}
