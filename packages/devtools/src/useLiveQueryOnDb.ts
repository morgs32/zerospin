import { useEffect, useMemo } from 'react';

import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { makeLiveQuery } from '@zerospin/live-query/makeLiveQuery';
import { useStore } from 'zustand/react';

export function useLiveQueryOnDb<
  DB extends { $client: ISqliteClient },
  A,
>(props: { read: (db: DB) => A; db: DB; deps: readonly unknown[] }) {
  'use no memo';
  const { db, read, deps } = props;
  /* oxlint-disable react/use-memo, eslint-plugin-react-hooks/exhaustive-deps -- Callers supply the changing inputs in deps. */
  const live = useMemo(
    () =>
      makeLiveQuery({
        client: db.$client,
        read: () => read(db),
        retryOnCommit: true,
      }),
    [db, ...deps],
  );
  /* oxlint-enable react/use-memo, eslint-plugin-react-hooks/exhaustive-deps */
  useEffect(() => live.subscribe(), [live]);
  return useStore(live.store);
}
