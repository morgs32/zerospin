import * as SQLite from '@livestore/wa-sqlite';
import SQLiteESMFactory from '@livestore/wa-sqlite/dist/wa-sqlite.mjs';

import { observeSqliteTables } from '../../observeSqliteTables.ts';
import type { ISqliteClient } from '../../types.ts';
import type { ISQLiteModuleFactory } from './waSqliteModuleFactory/waSqliteModuleFactory.ts';

type ISqliteControl = { savepoint: boolean; operation: string; name: string };
const schemaDropActions = new Set<number>([
  SQLite.SQLITE_DROP_INDEX, SQLite.SQLITE_DROP_TABLE, SQLite.SQLITE_DROP_TEMP_INDEX,
  SQLite.SQLITE_DROP_TEMP_TABLE, SQLite.SQLITE_DROP_TEMP_TRIGGER, SQLite.SQLITE_DROP_TEMP_VIEW,
  SQLite.SQLITE_DROP_TRIGGER, SQLite.SQLITE_DROP_VIEW, SQLite.SQLITE_DROP_VTABLE,
]);

/** Only identify control statements; SQLite supplies their operation and decoded name. */
function controlStatement(sql: string) {
  const keyword = () => {
    sql = sql.replace(/^(?:[\s;]|--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)*/, '');
    const word = /^[a-z]+/i.exec(sql)?.[0] ?? '';
    sql = sql.slice(word.length);
    return word.toUpperCase();
  };
  let word = keyword();
  const explained = word === 'EXPLAIN';
  if (explained) {
    word = keyword();
    if (word === 'QUERY') {
      keyword(); // PLAN
      word = keyword();
    }
  }
  return {
    control: ['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'].includes(word),
    explained,
  };
}

/**
 * Creates an in-memory SQLite3 instance and opened db using the given ESM module factory (default: browser-compatible).
 * Caller is responsible for calling sqlite3.close(db) when done.
 */
export async function makeInMemorySQLite3(
  moduleFactory: ISQLiteModuleFactory = SQLiteESMFactory,
): Promise<Pick<ISqliteClient, 'captureReadTables' | 'subscribeToTableChanges' | 'flushTableChanges'> & {
  sqlite3: ReturnType<typeof SQLite.Factory>;
  db: ReturnType<ReturnType<typeof SQLite.Factory>['open_v2Sync']>;
}> {
  const module = await moduleFactory();
  const sqlite3 = SQLite.Factory(module);
  const db = sqlite3.open_v2Sync(':memory:');
  sqlite3.exec(db, 'PRAGMA foreign_keys = ON;');
  let pendingWrites = new Map<string, number>();
  const committedWrites = new Map<string, number>();
  const savepoints: { name: string; writes: Map<string, number> }[] = [];
  const controls = new Map<number, ISqliteControl>();
  const schemaDropStatements = new Set<number>();
  let preparingControls: ISqliteControl[] | undefined;
  let dropsSchemaObject = false;
  let didCommit = false;
  const { recordRead, ...observation } = observeSqliteTables(add => {
    if (sqlite3.get_autocommit(db) === 0) return false;
    settleCommit();
    committedWrites.forEach(add);
    committedWrites.clear();
    return true;
  });

  sqlite3.set_authorizer(db, (_context, action, name, detail) => {
    if (schemaDropActions.has(action)) dropsSchemaObject = true;
    if (action === SQLite.SQLITE_READ && name) recordRead(name);
    if (action === SQLite.SQLITE_SAVEPOINT || action === SQLite.SQLITE_TRANSACTION) {
      preparingControls?.push({ savepoint: action === SQLite.SQLITE_SAVEPOINT, operation: name ?? '', name: detail ?? '' });
    }
    // Keep DELETE FROM table observable through update_hook by disabling truncation.
    return action === SQLite.SQLITE_DELETE && name && !name.startsWith('sqlite_') && !dropsSchemaObject
      ? SQLite.SQLITE_IGNORE
      : SQLite.SQLITE_OK;
  }, null);

  const settleCommit = () => {
    if (!didCommit || sqlite3.get_autocommit(db) === 0) return;
    for (const [name, count] of pendingWrites) {
      committedWrites.set(name, (committedWrites.get(name) ?? 0) + count);
    }
    pendingWrites.clear();
    savepoints.length = 0;
    didCommit = false;
  };

  const applyControl = (control: ISqliteControl | undefined) => {
    if (control === undefined) return;
    if (!control.savepoint) {
      if (control.operation === 'ROLLBACK') {
        pendingWrites.clear();
        savepoints.length = 0;
        didCommit = false;
      }
      return;
    }
    if (control.operation === 'BEGIN') {
      savepoints.push({ name: control.name, writes: new Map(pendingWrites) });
      return;
    }
    const foldName = (name: string) => name.replace(/[A-Z]/g, letter => letter.toLowerCase());
    const index = savepoints.findLastIndex(frame => foldName(frame.name) === foldName(control.name));
    const frame = savepoints[index];
    if (frame === undefined) throw new Error('Missing SQLite savepoint observation');
    if (control.operation === 'ROLLBACK') {
      pendingWrites = new Map(frame.writes);
      savepoints.splice(index + 1);
    } else if (control.operation === 'RELEASE') {
      savepoints.splice(index);
    }
  };

  const prepareStatements = sqlite3.statements.bind(sqlite3);
  sqlite3.statements = (connection, sql, options) => {
    const previous = preparingControls;
    const previousDrop = dropsSchemaObject;
    const compiledControls: ISqliteControl[] = [];
    preparingControls = compiledControls;
    dropsSchemaObject = false;
    try {
      const statements = prepareStatements(connection, sql, options);
      // The WASM API compiles batches eagerly. Isolate DROP's internal deletes
      // from a later DML DELETE so only the DML truncate optimization is disabled.
      if (statements.length > 1 && dropsSchemaObject) {
        const sources = statements.map(statement => sqlite3.sql(statement));
        for (const statement of statements) sqlite3.finalize(statement);
        const prepared: number[] = [];
        try {
          for (const source of sources) prepared.push(...sqlite3.statements(connection, source, options));
          return prepared;
        } catch (cause) {
          for (const statement of prepared) sqlite3.finalize(statement);
          throw cause;
        }
      }
      for (const statement of statements) {
        if (dropsSchemaObject) schemaDropStatements.add(statement);
        const kind = controlStatement(sqlite3.sql(statement));
        if (!kind.control) continue;
        const control = compiledControls.shift();
        if (control === undefined) throw new Error('Missing SQLite control metadata');
        if (!kind.explained) controls.set(statement, control);
      }
      return statements;
    } finally {
      preparingControls = previous;
      dropsSchemaObject = previousDrop;
    }
  };
  const stepStatement = sqlite3.step.bind(sqlite3);
  sqlite3.step = statement => {
    const previousDrop = dropsSchemaObject;
    dropsSchemaObject = schemaDropStatements.has(statement);
    try {
      const result = stepStatement(statement);
      if (result === SQLite.SQLITE_DONE) applyControl(controls.get(statement));
      settleCommit();
      return result;
    } catch (cause) {
      // An implicit/full transaction rollback may follow a failed step.
      if (sqlite3.get_autocommit(db) !== 0) {
        pendingWrites.clear();
        savepoints.length = 0;
        didCommit = false;
      }
      throw cause;
    } finally {
      dropsSchemaObject = previousDrop;
    }
  };
  const finalizeStatement = sqlite3.finalize.bind(sqlite3);
  sqlite3.finalize = statement => {
    try {
      return finalizeStatement(statement);
    } finally {
      controls.delete(statement);
      schemaDropStatements.delete(statement);
      settleCommit();
    }
  };

  // Count writes inside sqlite3_step. A live query here would reenter the
  // connection before the write statement has finished.
  sqlite3.update_hook(db, (_updateType, _databaseName, tableName, _rowId) => {
    if (tableName !== null) {
      pendingWrites.set(tableName, (pendingWrites.get(tableName) ?? 0) + 1);
    }
  });

  // Wait until SQLite finishes committing before publishing the counts.
  sqlite3.commit_hook(db, () => {
    didCommit = true;
    return 0;
  });

  return { sqlite3, db, ...observation };
}
