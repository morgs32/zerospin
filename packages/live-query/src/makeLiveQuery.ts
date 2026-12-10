import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { createStore } from 'zustand/vanilla';

function makeQueryDiagnostic(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error('Live query failed.', { cause: error });
}

/** One synchronous query store and its committed-table subscription. */
export function makeLiveQuery<RESULT>(props: {
  client: ISqliteClient;
  read: () => RESULT;
  /** Diagnostic readers can retain their last value and retry after a relevant commit. */
  retryOnCommit?: boolean;
  onError?: (error: unknown) => void;
}) {
  const { client, read, retryOnCommit = false, onError } = props;
  const initialRead = client.captureReadTables(read);
  let watchedTables = initialRead.tables;
  const store = createStore<{
    data: RESULT;
    error: Error | undefined;
    failure: { readonly error: unknown } | null;
    updatedAt: Date | undefined;
  }>()(() => ({
    data: initialRead.result,
    error: undefined,
    failure: null,
    updatedAt: undefined,
  }));
  let subscriptions = 0;
  let detach: (() => void) | undefined;
  let pendingReads = 0;
  let isReading = false;
  let failed = false;

  const publish = (next: Partial<ReturnType<typeof store.getState>>) => {
    try {
      store.setState(next);
    } catch (cause) {
      // Store observers do not own the query result or the committed write.
      console.error('Live-query observer threw', cause);
    }
  };
  const runQuery = () => {
    pendingReads += 1;
    if (isReading) return;
    isReading = true;
    try {
      while (pendingReads > 0 && subscriptions > 0 && !failed) {
        pendingReads -= 1;
        let next: Partial<ReturnType<typeof store.getState>>;
        try {
          const snapshot = client.captureReadTables(read);
          watchedTables = snapshot.tables;
          next = {
            data: snapshot.result,
            error: undefined,
            failure: null,
            updatedAt: new Date(),
          };
        } catch (error) {
          if (!retryOnCommit) {
            failed = true;
            const release = detach;
            detach = undefined;
            try {
              release?.();
            } catch (cause) {
              console.error('Live-query subscription cleanup threw', cause);
            }
            try {
              onError?.(error);
            } catch (cause) {
              console.error('Live-query failure reporter threw', cause);
            }
          }
          next = { error: makeQueryDiagnostic(error), failure: { error } };
        }
        publish(next);
      }
    } finally {
      pendingReads = 0;
      isReading = false;
    }
  };

  const subscribe = () => {
    subscriptions += 1;
    if (subscriptions === 1 && !failed) {
      // Install before catch-up so reentrant committed writes are queued.
      detach = client.subscribeToTableChanges(changedTables => {
        if (changedTables.size === 0) return;
        if ([...watchedTables].some(name => changedTables.has(name))) {
          runQuery();
        }
      });
      runQuery();
    }
    let isSubscribed = true;
    return () => {
      if (!isSubscribed) return;
      isSubscribed = false;
      subscriptions -= 1;
      if (subscriptions === 0) {
        detach?.();
        detach = undefined;
        pendingReads = 0;
      }
    };
  };

  return { store, subscribe };
}
