import { useMemo, useSyncExternalStore } from 'react';

import type { ICommandHistorySession } from '@zerospin/core/commandHistory/types';

/** A committed reader owns the live subscription. Render and server snapshots never start delivery. */
export function useCommandHistory(props: {
  session: ICommandHistorySession;
  limit?: number;
}) {
  const { session, limit = 50 } = props;
  const history = session.commandHistory;
  if (!history) throw new Error('Command history requires a browser Session');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError(
      'Command history limit must be an integer from 1 through 100',
    );
  }
  const reader = useMemo(() => history.open({ limit }), [history, limit]);
  const snapshot = useSyncExternalStore(
    reader.subscribe,
    reader.getSnapshot,
    reader.getSnapshot,
  );
  return { ...snapshot, loadOlder: reader.loadOlder };
}
