import { RowChanges, type IRowChange, type IRowChanges } from './rowChanges.ts';
import type { ISqliteClient, ITableChangeListener } from './types.ts';

/** Keep row detail only when it covers every write to the table in this batch. */
class CommittedTables {
  readonly names = new Set<string>();
  readonly rows = new Map<string, readonly IRowChange[]>();

  add(name: string, count?: number, changes?: IRowChanges) {
    const prior = this.rows.get(name);
    // An earlier reentrant commit may already require a table-wide notification.
    if (!prior && this.names.has(name)) return;
    this.names.add(name);
    const rows = changes?.get(name);
    const replaced =
      changes instanceof RowChanges && changes.replacedTables?.has(name);
    if (rows && (replaced || rows.length === count)) {
      this.rows.set(name, prior ? prior.concat(rows) : rows);
    } else {
      this.rows.delete(name);
    }
  }
}

type ITableObservation = Pick<
  ISqliteClient,
  'captureReadTables' | 'subscribeToTableChanges' | 'flushTableChanges'
> & { recordRead(name: string): void };

/** Both SQLite hosts report update-hook counts after commit and false while in a transaction. */
export function observeSqliteTables(
  collect: (add: (count: number, name: string) => void) => boolean,
): ITableObservation {
  const listeners = new Set<ITableChangeListener>();
  let readTables: Set<string> | undefined;
  let batch = new CommittedTables();
  let isFlushing = false;

  return {
    recordRead(name) {
      readTables?.add(name);
    },
    captureReadTables(read) {
      const previous = readTables;
      const tables = new Set<string>();
      readTables = tables;
      try {
        return { result: read(), tables };
      } finally {
        readTables = previous;
        for (const name of tables) previous?.add(name);
      }
    },
    subscribeToTableChanges(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flushTableChanges(restored, changes) {
      for (const name of restored ?? []) batch.add(name);
      // Pair each commit with its own counts before coalescing reentrant writes.
      while (collect((count, name) => batch.add(name, count, changes))) {
        if (isFlushing || !batch.names.size) return;
        const { names, rows } = batch;
        batch = new CommittedTables();
        changes = undefined;
        const previous = readTables;
        readTables = undefined;
        isFlushing = true;
        try {
          for (const listener of [...listeners]) {
            if (!listeners.has(listener)) continue;
            try {
              listener(names, rows);
            } catch (cause) {
              console.error('SQLite committed-table observer threw', cause);
            }
          }
        } finally {
          isFlushing = false;
          readTables = previous;
        }
      }
    },
  };
}
