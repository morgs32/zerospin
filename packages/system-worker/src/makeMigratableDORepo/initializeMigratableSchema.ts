import type { ISqliteTableDefinition } from '@zerospin/core/drizzle/definition/compileSqliteTableDefinition';
import {
  isApplicationSchemaObject,
  validateDbSchema,
} from '@zerospin/core/drizzle/provisionDb/validateDbSchema';
import type { IDb, IDbConfig } from '@zerospin/core/drizzle/types';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { applyMigratableDORepoMigrationTx } from './applyMigratableDORepoMigrationTx.js';
import {
  prepareMigrationHistory,
  validateMigrationHistory,
} from './migrationHistory.js';
import {
  APPLIED_MIGRATIONS_TABLE,
  readMigrationLedger,
} from './migrationLedger.js';
import { migrationLedgerDbConfig } from './migrationLedgerDbConfig.js';
import { provisionMigratableSchemaTx } from './provisionMigratableSchemaTx.js';
import type { IMigratableDORepoMigration } from './types.js';

type IMigrationActivation<CONFIG extends IDbConfig> = {
  ctx: DurableObjectState;
  db: IDb<CONFIG>;
  dbConfig: CONFIG;
  isBootstrapped: boolean;
  readMaterializedTables?:
    | ((db: Pick<IDb, 'get' | 'all'>) => readonly ISqliteTableDefinition[])
    | undefined;
  migrations: readonly IMigratableDORepoMigration[];
};

/** Inspect the retained ledger and physical graph without changing either. */
const readMigrationSource = Effect.fn('MigratableDORepo.readSource')(function* <
  CONFIG extends IDbConfig,
>(props: IMigrationActivation<CONFIG>) {
  const {
    ctx,
    db,
    dbConfig,
    isBootstrapped,
    migrations,
    readMaterializedTables,
  } = props;
  const history = yield* prepareMigrationHistory(migrations);
  if (
    dbConfig.definition.provisioning.some(
      table => table.name === APPLIED_MIGRATIONS_TABLE,
    )
  ) {
    return yield* makeZerospinError({
      code: 'migratable-do-repo-migrations-invalid',
      message: 'applied_migrations is reserved for framework migration history',
    });
  }
  const definition = {
    ...dbConfig.definition,
    provisioning: [
      ...dbConfig.definition.provisioning,
      ...migrationLedgerDbConfig.definition.provisioning,
    ],
  };
  const objects = yield* Effect.try({
    try: () =>
      db
        .all<{ name: string; type: string }>(
          sql`SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view', 'trigger')`,
        )
        .filter(isApplicationSchemaObject),
    catch: error =>
      ensureZerospinError({
        code: 'migratable-do-repo-ledger-failed',
        message: 'Failed to inspect migration storage',
        error,
      }),
  });

  if (
    !objects.some(
      object =>
        object.type === 'table' && object.name === APPLIED_MIGRATIONS_TABLE,
    )
  ) {
    if (isBootstrapped || objects.length !== 0) {
      return yield* makeZerospinError({
        code: 'migratable-do-repo-storage-reset-required',
        message: 'Unstamped Durable Object storage requires empty storage',
      });
    }
    if (!ctx.storage.kv.list({ limit: 1 })[Symbol.iterator]().next().done) {
      return yield* makeZerospinError({
        code: 'migratable-do-repo-storage-reset-required',
        message:
          'The Repo has retained key-value data but no compatible schema',
      });
    }
    return { definition, history, installed: null };
  }

  const installedDefinition = (
    connection: Pick<IDb, 'get' | 'all'>,
    tables = dbConfig.definition.provisioning,
  ) => ({
    ...definition,
    provisioning: [
      ...tables,
      ...migrationLedgerDbConfig.definition.provisioning,
      ...(readMaterializedTables?.(connection) ?? []),
    ],
  });
  const applied = yield* readMigrationLedger(db);
  yield* validateMigrationHistory({ history, applied });
  const migration = history[applied.length];
  if (migration && migration.sourceTables === undefined) {
    return yield* makeZerospinError({
      code: 'migratable-do-repo-migrations-invalid',
      message: `Migration ${migration.id} must declare the supported source tables`,
    });
  }
  // Only the first pending source exists for read-only inspection. Applying
  // its SQL to discover the next source would commit a partial upgrade.
  const next = history[applied.length + 1];
  if (migration && next) {
    return yield* makeZerospinError({
      code: 'migratable-do-repo-migrations-invalid',
      message: `Cannot verify the source of migration ${next.id} before applying migration ${migration.id}`,
    });
  }
  yield* validateDbSchema(db, {
    definition: installedDefinition(db, migration?.sourceTables),
  });
  return {
    definition,
    history,
    installed: { migration, installedDefinition },
  };
});

/** Validate the physical source before registration and report whether the current tables exist. */
export const preflightRepoStorage = Effect.fn(
  'MigratableDORepo.preflightRepoStorage',
)(function* <CONFIG extends IDbConfig>(props: IMigrationActivation<CONFIG>) {
  const { installed } = yield* readMigrationSource(props);
  return installed !== null && installed.migration === undefined;
});

/**
 * The activation gate rechecks the migration source after preflight. A constructor
 * failure can discard unconfirmed storage writes even after a local transaction
 * succeeds.
 *
 * 1. Read the installed prefix.
 * 2. Provision an empty database.
 * 3. Apply the single verified transition, if needed.
 */
export const initializeMigratableSchema = Effect.fn(
  'MigratableDORepo.initializeSchema',
)(function* <CONFIG extends IDbConfig>(props: IMigrationActivation<CONFIG>) {
  const { ctx, db } = props;
  const confirmWrites = Effect.tryPromise({
    try: () => ctx.storage.sync(),
    catch: error =>
      ensureZerospinError({
        code: 'migratable-do-repo-durability-failed',
        message: 'Failed to confirm schema writes',
        error,
      }),
  });

  // 1 — An unstamped database with existing application objects must fail
  // inspection rather than receive a fresh history.
  const { definition, history, installed } = yield* readMigrationSource(props);

  // 2 — Install the current graph and its complete ledger together. Replaying old
  // migrations here would apply changes twice.
  if (installed === null) {
    yield* provisionMigratableSchemaTx(db, { definition, history });
    yield* confirmWrites;
    return;
  }

  // 3 — Commit the SQL, ledger stamp and final schema validation together.
  const { migration, installedDefinition } = installed;
  if (migration) {
    yield* applyMigratableDORepoMigrationTx(db, {
      migration,
      history,
      installedDefinition,
    });
    yield* confirmWrites;
  }
});
