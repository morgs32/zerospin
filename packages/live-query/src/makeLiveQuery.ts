import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import {
  makePredicateDependencies,
  type IPredicateDependencies,
} from '@zerospin/core/models/reads/predicateDependencies';
import { createStore } from 'zustand/vanilla';

function makeQueryDiagnostic(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error('Live query failed.', { cause: error });
}

/** One synchronous query store and its committed-table subscription. */
export function makeLiveQuery<RESULT>(props: {
  client: ISqliteClient;
  read: (dependencies: IPredicateDependencies) => RESULT;
  /** Diagnostic readers can retain their last value and retry after a relevant commit. */
  retryOnCommit?: boolean;
  onError?: (error: unknown) => void;
}) {
  const { client, read, retryOnCommit = false, onError } = props;
  const capture = () => {
    const dependencies = makePredicateDependencies();
    return {
      dependencies,
      ...client.captureReadTables(() => read(dependencies)),
    };
  };
  let snapshot = capture();
  const store = createStore<{
    data: RESULT;
    error: Error | undefined;
    failure: { readonly error: unknown } | null;
    updatedAt: Date | undefined;
  }>()(() => ({
    data: snapshot.result,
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
          snapshot = capture();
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

  /*
   * Share one SQLite subscription across readers of this live query.
   * 1. Start observing commits before the first catch-up read.
   * 2. Rerun once when a row predicate or physical table matches.
   * 3. Release the listener when the last reader leaves.
   */
  const subscribe = () => {

    // 1 — A write can commit between the initial snapshot and React's effect.
    subscriptions += 1;
    if (subscriptions === 1 && !failed) {
      // Install before catch-up so reentrant committed writes are queued.
      detach = client.subscribeToTableChanges((tables, changes) => {

        // 2 — A tracked table with an empty change set may have been rewritten
        // without changing the visible rows during Node view installation.
        const { dependencies } = snapshot;
        if (changes && dependencies.matches(changes)) return runQuery();
        // Raw SQL readers or writes lack row detail. Keep SQLite's table fallback.
        for (const table of tables) {
          if (!snapshot.tables.has(table)) continue;
          if (changes?.has(table) && dependencies.tracks(table)) continue;
          return runQuery();
        }
      });
      runQuery();
    }

    // 3 — A repeated cleanup must never detach another reader's subscription.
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
