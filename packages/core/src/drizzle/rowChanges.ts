type IRow = Readonly<Record<string, unknown>>;

export interface IRowChange {
  readonly before?: IRow;
  readonly after?: IRow;
}

export type IRowChanges = ReadonlyMap<string, readonly IRowChange[]>;

export class RowChanges extends Map<string, IRowChange[]> {
  replacedTables?: ReadonlySet<string>;

  append(name: string, change: IRowChange) {
    const changes = this.get(name);
    if (changes) changes.push(change);
    else this.set(name, [change]);
  }

  merge(changes: IRowChanges) {
    for (const [name, rows] of changes) {
      const current = this.get(name);
      if (!current) {
        this.set(name, [...rows]);
      } else {
        for (const row of rows) current.push(row);
      }
    }
  }
}

export const transactionRows = Symbol('transactionRows');

export function rowChanges(tx: object) {
  const rows: unknown = Reflect.get(tx, transactionRows);
  return rows instanceof RowChanges ? rows : undefined;
}

/** A full Node install supplies the final visible difference, including unchanged models. */
export function replaceRowChanges(tx: object, changes: IRowChanges) {
  const rows = rowChanges(tx);
  if (!rows) return;
  rows.replacedTables = new Set(changes.keys());
  for (const [name, delta] of changes) rows.set(name, [...delta]);
}

type IRowObserver = (changes: IRowChanges) => void;
const observers = new WeakMap<object, Set<IRowObserver>>();

/** Durable SQLite has no table hooks. Observe its successful makeTx commits directly. */
export function subscribeToRowChanges(db: object, observer: IRowObserver) {
  const listeners = observers.get(db) ?? new Set<IRowObserver>();
  listeners.add(observer);
  observers.set(db, listeners);
  return () => {
    listeners.delete(observer);
    if (!listeners.size) observers.delete(db);
  };
}

export function makeRowObservation(db: object) {
  const listeners = observers.get(db);
  if (!listeners) return;
  let changes: RowChanges | undefined;
  return {
    collect(tx: object) {
      // Browser and native SQLite already own a collector on the transaction.
      changes = rowChanges(tx);
      if (!changes) {
        changes = new RowChanges();
        return changes;
      }
      return undefined;
    },
    publish() {
      if (!changes?.size) return;
      for (const listener of listeners) {
        try {
          listener(changes);
        } catch (cause) {
          console.error('Committed row observer threw', cause);
        }
      }
    },
  };
}
