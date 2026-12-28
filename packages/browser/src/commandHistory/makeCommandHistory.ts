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
  let olderRequested = false;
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
  // A poll may jump over several pages. Read backward to a known position
  // before joining the suffix. Never bridge a gap with an unrelated older page.
  async function install(page: IPage, older: boolean, fromCache: boolean) {
    const pages = [page];
    // Keep only the visible window. If delivery outran it, scan the gap for
    // staged pairs without retaining every other Actor command in memory.
    const waiting = new Set(
      [...local.values()].filter(row => row.outcome === null).map(historyKey),
    );
    const settled = new Set<string | null>();
    function matchSubmissions(part: IPage) {
      for (const row of part.commands) {
        const key = historyKey({ stagingOutcome: null, ...row });
        if (waiting.delete(key)) settled.add(key);
      }
    }
    matchSubmissions(page);
    const head = finals[0];
    const previous = head && position(head);
    let count = page.commands.length;
    let tail = page.commands.at(-1);
    while (
      active &&
      !older &&
      !fromCache &&
      previous &&
      tail &&
      position(tail) > previous &&
      page.hasOlder &&
      (count < capacity || waiting.size > 0)
    ) {
      const next = await connection.readHistoryPage(
        { limit, beforeActorCommandIndex: position(tail) },
        false,
      );
      if (!active || !next?.commands.length) break;
      page = next;
      matchSubmissions(page);
      if (count < capacity) pages.push(page);
      count += page.commands.length;
      tail = page.commands.at(-1);
    }
    if (!active) return;
    const known = new Map(finals.map(entry => [historyKey(entry), entry]));
    const incoming: ICommandHistoryEntry[] = [];
    for (const part of pages) {
      remember(part.originals ?? []);
      for (const row of part.commands) {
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
    for (const key of settled) local.delete(key);
    if (older) {
      finals.push(...incoming);
      // Reserve one live page beyond explicitly requested rows.
      capacity = finals.length + limit;
      hasOlder = page.hasOlder;
    } else if (incoming.length) {
      const last = position(incoming.at(-1)!);
      const overlap = finals.findIndex(row => position(row) === last);
      if (overlap >= 0) incoming.push(...finals.slice(overlap + 1));
      hasOlder =
        count > capacity ||
        incoming.length > capacity ||
        (overlap >= 0 && capacity > limit ? hasOlder : page.hasOlder);
      finals = incoming.slice(0, capacity);
    }
    loading = false;
    render();
  }
  async function read(older = false) {
    if (!active) return;
    if (busy) {
      if (older) olderRequested = true;
      else refreshRequested = true;
      return;
    }
    const last = finals.at(-1);
    if (older && (!hasOlder || !last)) return;
    busy = true;
    clearTimeout(timer);
    loading = initial || older;
    error = null;
    render();
    try {
      const request =
        older && last
          ? { limit, beforeActorCommandIndex: position(last) }
          : { limit };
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
      if (active && page) await install(page, older, false);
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
        if (olderRequested) {
          olderRequested = false;
          void read(true);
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
      void read(true);
    },
    dispose,
  };
}
