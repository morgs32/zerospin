import { makeZerospinError } from '@zerospin/error';

export type IDiscoveryStore = 'user' | 'references' | 'aggregates' | 'services';

export function readDiscoveryValue(store: IDBObjectStore, key: string) {
  return new Promise<unknown>((resolve, reject) => {
    const read = store.get(key);
    read.onsuccess = () => resolve(read.result);
    read.onerror = () => reject(read.error);
  });
}

/** Work may await requests on this transaction. Await its commit before publishing the result. */
export async function discoveryTransaction<A>(
  stores: IDiscoveryStore[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<A>,
): Promise<A> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('zerospin:connected-user', 2);
    let blocked = false;
    open.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion === 0) {
        for (const name of ['user', 'references', 'aggregates', 'services']) {
          open.result.createObjectStore(name);
        }
      } else {
        // Original submissions exist in each Node. Drop only derived history pages.
        open.transaction
          ?.objectStore('references')
          .delete(
            IDBKeyRange.bound(
              'command-history:',
              'command-history;',
              false,
              true,
            ),
          );
      }
    };
    open.onsuccess = () => {
      if (blocked) open.result.close();
      else resolve(open.result);
    };
    open.onerror = () => reject(open.error);
    open.onblocked = () => {
      blocked = true;
      reject(makeZerospinError('node-discovery-blocked'));
    };
  });
  try {
    const tx = db.transaction(stores, mode);
    const commit = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(tx.error ?? makeZerospinError('node-discovery-incomplete'));
    });
    try {
      const [value] = await Promise.all([work(tx), commit]);
      return value;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // IndexedDB already finished the transaction.
      }
      throw error;
    }
  } finally {
    db.close();
  }
}
