import type {
  ICommandHistory,
  ICommandHistoryEntry,
  ICommandHistorySnapshot,
} from '@zerospin/core/commandHistory/types';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import { isZerospinError } from '@zerospin/error';
import { isEqual } from 'es-toolkit';

import { isNodeAdmissionRejected } from '../Node/isNodeAdmissionRejected.ts';

import type { IHistoryConnection, IHistoryStore } from './types.ts';

const empty: ICommandHistorySnapshot = {
  data: [],
  hasOlder: false,
  loading: false,
  error: null,
};

function historyKey(entry: ICommandHistoryEntry) {
  const { sessionId, sessionIndex, id } = entry;
  if (sessionId === null || sessionIndex === null) return id;
  return sessionSubmissionKey({ sessionId, sessionIndex });
}

function position(
  entry: Pick<ICommandHistoryEntry, 'actorCommandIndex'> & {
    aggregateIndex?: number | null;
  },
) {
  // Standalone documents page their own execution order without an Actor Chain.
  return entry.actorCommandIndex ?? entry.aggregateIndex ?? 0;
}

type IReady = NonNullable<ReturnType<IHistoryStore['getState']>['initialized']>;
type ISource = {
  store: IHistoryStore;
  connection(): IHistoryConnection | undefined;
  staged(initialized: IReady): readonly ICommandHistoryEntry[];
};
type IPage = NonNullable<
  Awaited<ReturnType<IHistoryConnection['readHistoryPage']>>
>;

/** A new Session or Node detaches the previous reader before a late reply can publish. */
export function makeCommandHistory(source: ISource): ICommandHistory {
  return {
    open({ limit }) {
      const listeners = new Set<() => void>();
      let snapshot = empty;
      let stop: (() => void) | undefined;
      let live: ReturnType<typeof followHistory> | undefined;
      function publish(next: ICommandHistorySnapshot) {
        if (isEqual(snapshot, next)) return;
        snapshot = next;
        for (const listener of listeners) listener();
      }
      function start() {
        let database: IReady | null = null;
        let progress: ReturnType<IHistoryStore['getState']>['nodeState'];
        function observe() {
          const { initialized, status, nodeState } = source.store.getState();
          const ready =
            status === 'ready' &&
            nodeState?.authentication !== 'rejected' &&
            nodeState?.authentication !== 'signed-out'
              ? initialized
              : null;
          const previous = progress;
          progress = nodeState;
          // Replica deliveries replace the wrapper even when the SQLite journal is unchanged.
          if (
            database?.db === ready?.db &&
            database?.sessionId === ready?.sessionId &&
            previous?.nodeId === nodeState?.nodeId
          ) {
            if (
              previous?.nodeIndex !== nodeState?.nodeIndex ||
              previous?.blockedWork !== nodeState?.blockedWork ||
              previous?.authentication !== nodeState?.authentication
            ) {
              live?.refresh();
            }
            return;
          }
          live?.dispose();
          live = undefined;
          database = ready;
          publish(empty);
          const connection = ready && source.connection();
          if (!ready || !connection) return;
          live = followHistory({
            ready,
            connection,
            limit,
            staged: source.staged,
            publish,
          });
          live.start();
        }
        const unsubscribe = source.store.subscribe(observe);
        observe();
        return () => {
          unsubscribe();
          live?.dispose();
          live = undefined;
          snapshot = empty;
        };
      }
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          if (listeners.size === 1) stop = start();
          return () => {
            listeners.delete(listener);
            if (!listeners.size) stop?.();
          };
        },
        loadOlder: () => live?.loadOlder(),
      };
    },
  };
}

function followHistory(props: {
  ready: IReady;
  connection: IHistoryConnection;
  limit: number;
  staged: ISource['staged'];
  publish(snapshot: ICommandHistorySnapshot): void;
}) {
  const { ready, connection, limit, staged, publish } = props;
  let active = true;
  let busy = false;
  let refreshRequested = false;
  let requestedBefore: number | undefined;
  let initial = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hasOlder = false;
  let loading = false;
  let error: Error | null = null;
  let capacity = limit;
  let finals: ICommandHistoryEntry[] = [];
  const local = new Map<string | null, ICommandHistoryEntry>();
  function render() {
    if (!active) return;
    const pending = [...local.values()].sort(
      (a, b) =>
        (b.stagingOutcome?.completedAt.getTime() ?? 0) -
        (a.stagingOutcome?.completedAt.getTime() ?? 0),
    );
    publish({ data: [...pending, ...finals], hasOlder, loading, error });
  }
  function remember(rows: readonly ICommandHistoryEntry[]) {
    const known = new Set(finals.map(historyKey));
    for (const row of rows) {
      const key = historyKey(row);
      if (known.has(key)) continue;
      if (!local.has(key) || row.id || row.outcome) local.set(key, row);
    }
  }
  function readJournal() {
    if (!active) return;
    remember(staged(ready));
    render();
  }
  // Publish the window before searching for skipped submissions. Check at
  // most one additional page per poll, even on the first read of a long history.
  let reconciledThrough = 0;
  let scan: { head: number; before: number } | undefined;
  async function reconcile() {
    const head = finals[0];
    const tail = finals.at(-1);
    if (!head || !tail) return;
    const latest = position(head);
    if (![...local.values()].some(row => row.outcome === null)) {
      reconciledThrough = latest;
      scan = undefined;
      return;
    }
    // An offline cache can end before the actual beginning of history.
    if (!hasOlder) return;
    if (!scan) {
      if (position(tail) <= reconciledThrough) {
        reconciledThrough = latest;
        return;
      }
      scan = { head: latest, before: position(tail) };
    }
    const page = await connection.readHistoryPage(
      {
        limit: 100,
        beforeActorCommandIndex: scan.before,
      },
      false,
    );
    if (!active || !page?.commands.length) return;
    for (const row of page.commands) {
      local.delete(historyKey({ stagingOutcome: null, ...row }));
    }
    scan.before = position(page.commands.at(-1)!);
    if (!page.hasOlder || scan.before <= reconciledThrough) {
      reconciledThrough = scan.head;
      scan = undefined;
    }
    render();
  }
  async function install(page: IPage, older: boolean, fromCache: boolean) {
    const pages = [page];
    const head = finals[0];
    const previous = head ? position(head) : 0;
    // A queued page belongs to the visible tail at click time. Keep the
    // intervening positions until that page joins the window.
    let count = page.commands.length;
    let tail = page.commands.at(-1);
    while (
      active &&
      !older &&
      !fromCache &&
      tail &&
      position(tail) > previous &&
      page.hasOlder &&
      previous > 0 &&
      count < capacity + (requestedBefore === undefined ? 0 : limit)
    ) {
      const next = await connection.readHistoryPage(
        { limit, beforeActorCommandIndex: position(tail) },
        false,
      );
      if (!active || !next?.commands.length) break;
      page = next;
      pages.push(page);
      count += page.commands.length;
      tail = page.commands.at(-1);
    }
    if (!active) return;
    // A larger jump cannot join the requested tail within this window.
    // Serve the user's page first and let the next poll replace the head.
    if (
      !older &&
      requestedBefore !== undefined &&
      tail &&
      position(tail) > previous
    ) {
      return;
    }
    const known = new Map(finals.map(entry => [historyKey(entry), entry]));
    const incoming: ICommandHistoryEntry[] = [];
    for (const part of pages) {
      remember(part.originals ?? []);
      for (const row of part.commands) {
        // Byte-limited pages can grow on refresh. The queued read owns
        // every position below its cursor.
        if (
          !older &&
          requestedBefore !== undefined &&
          position(row) < requestedBefore
        ) {
          break;
        }
        const entry = { stagingOutcome: null, ...row };
        const key = historyKey(entry);
        const original = local.get(key) ?? known.get(key);
        local.delete(key);
        incoming.push({
          ...entry,
          stagingOutcome:
            entry.stagingOutcome ?? original?.stagingOutcome ?? null,
        });
      }
    }
    if (older) {
      finals.push(...incoming);
      // Reserve one live page beyond explicitly requested rows.
      capacity = finals.length + limit;
      hasOlder = page.hasOlder;
    } else if (incoming.length) {
      const last = position(incoming.at(-1)!);
      const overlap = finals.findIndex(row => position(row) === last);
      if (overlap >= 0) incoming.push(...finals.slice(overlap + 1));
      if (requestedBefore !== undefined) {
        capacity = Math.max(capacity, incoming.length);
      }
      hasOlder =
        count > capacity ||
        incoming.length > capacity ||
        (overlap >= 0 && capacity > limit ? hasOlder : page.hasOlder);
      finals = incoming.slice(0, capacity);
    }
    loading = false;
    render();
  }
  async function read(beforeActorCommandIndex?: number) {
    if (!active) return;
    const older = beforeActorCommandIndex !== undefined;
    if (busy) {
      if (older) requestedBefore = beforeActorCommandIndex;
      else refreshRequested = true;
      return;
    }
    busy = true;
    clearTimeout(timer);
    loading = initial || older;
    error = null;
    render();
    try {
      const request = older ? { limit, beforeActorCommandIndex } : { limit };
      const submissions = await connection.readHistorySubmissions();
      if (!active) return;
      remember(submissions);
      render();
      if (initial) {
        initial = false;
        const saved = await connection.readHistoryPage(request, true);
        if (active && saved) await install(saved, false, true);
      }
      if (!active) return;
      const page = await connection.readHistoryPage(request, false);
      if (active && page) {
        await install(page, older, false);
        if (active && !older && requestedBefore === undefined) {
          await reconcile();
        }
      }
    } catch (cause) {
      if (!active) return;
      if (
        isNodeAdmissionRejected(cause) ||
        (isZerospinError(cause) &&
          [
            'session-access-revoked',
            'node-signed-out',
            'node-authentication-cancelled',
            'node-authentication-rejected',
            'node-development-history-replaced',
            'node-offline-identity-missing',
            'standalone-capability-stale',
          ].includes(cause.code))
      ) {
        dispose();
        publish(empty);
        return;
      }
      error =
        cause instanceof Error
          ? cause
          : new Error('Could not read command history');
    } finally {
      busy = false;
      loading = false;
      if (active) {
        timer = setTimeout(refresh, refreshRequested ? 0 : 2000);
        refreshRequested = false;
        render();
        if (requestedBefore !== undefined) {
          const cursor = requestedBefore;
          requestedBefore = undefined;
          void read(cursor);
        }
      }
    }
  }
  function refresh() {
    void read();
  }
  const unsubscribe = ready.db.$client.subscribeToTableChanges(tables => {
    if (tables.has('commands')) readJournal();
  });
  globalThis.addEventListener('online', refresh);
  function dispose() {
    if (!active) return;
    active = false;
    local.clear();
    finals = [];
    clearTimeout(timer);
    unsubscribe();
    globalThis.removeEventListener('online', refresh);
  }
  return {
    start() {
      readJournal();
      refresh();
    },
    refresh,
    loadOlder() {
      const last = finals.at(-1);
      if (hasOlder && last && !loading) void read(position(last));
    },
    dispose,
  };
}
