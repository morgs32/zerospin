import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import {
  makeContractReadDb,
  type IContractReadDb,
} from '@zerospin/core/contracts/make/makeContractReadDb';
import type { ISqliteDrizzleDb } from '@zerospin/core/drizzle/types';
import type { IModelSources } from '@zerospin/core/models/selectionModels';
import type { IAnyModels } from '@zerospin/core/models/types';
import { isSoleAsyncSuspension } from '@zerospin/core/sessionExecution/isSoleAsyncSuspension';
import type { ISessionLifecycleState } from '@zerospin/core/sessionFailure/types';
import { makeZerospinError } from '@zerospin/error';
import { makeLiveQuery } from '@zerospin/live-query/makeLiveQuery';
import { runSynchronousExit } from '@zerospin/shapes';
import { Cause, Effect, Exit } from 'effect';
import { isEqual } from 'es-toolkit';
import { useStore } from 'zustand/react';

import { SessionQueryError } from './SessionQueryError.js';

type ILiveQueryModels<MODELS extends IAnyModels> = IModelSources & {
  readonly models: MODELS;
};

type ILiveQuerySession<MODELS extends IAnyModels> = {
  readonly store: {
    subscribe(listener: () => void): () => void;
    getState(): ISessionLifecycleState & {
      initialized: { db: ISqliteDrizzleDb } | null;
    };
  };
} & (
  | ILiveQueryModels<MODELS>
  | { readonly sessionDefinition: ILiveQueryModels<MODELS> }
);

type ILiveQueryInputs<MODELS extends IAnyModels, KEY, A, E> =
  | {
      key: KEY;
      query: (db: IContractReadDb<MODELS>, key: KEY) => Effect.Effect<A, E>;
    }
  | {
      key?: never;
      query: (db: IContractReadDb<MODELS>) => Effect.Effect<A, E>;
    };

type ILiveQuerySnapshot<A> = {
  readonly data: A;
  readonly updatedAt: Date | undefined;
};

export function useLiveQuery<MODELS extends IAnyModels, KEY, A, E>(props: {
  session: ILiveQuerySession<MODELS>;
  key: KEY;
  query: (db: IContractReadDb<MODELS>, key: KEY) => Effect.Effect<A, E>;
}): ILiveQuerySnapshot<A>;
export function useLiveQuery<MODELS extends IAnyModels, A, E>(props: {
  session: ILiveQuerySession<MODELS>;
  key?: undefined;
  query: (db: IContractReadDb<MODELS>) => Effect.Effect<A, E>;
}): ILiveQuerySnapshot<A>;
export function useLiveQuery<MODELS extends IAnyModels, KEY, A, E>(
  props: { session: ILiveQuerySession<MODELS> } & ILiveQueryInputs<
    MODELS,
    KEY,
    A,
    E
  >,
): ILiveQuerySnapshot<A> {
  const { session, key } = props;
  const { models, aggregateModels, serviceModels } =
    'sessionDefinition' in session ? session.sessionDefinition : session;
  const getDb = () => session.store.getState().initialized?.db ?? null;
  const db = useSyncExternalStore(session.store.subscribe, getDb, getDb);
  const [previousKey, setPreviousKey] = useState(() => key);
  const stableKey = isEqual(previousKey, key) ? previousKey : key;
  if (!Object.is(stableKey, previousKey)) setPreviousKey(() => stableKey);

  const live = useMemo(() => {
    if (db === null) {
      const { status, failure } = session.store.getState();
      throw new SessionQueryError(
        session,
        status === 'failed' && failure !== null
          ? failure
          : makeZerospinError({
              code: 'session-store-not-initialized',
              message: 'Session store is not initialized',
            }),
      );
    }
    return makeLiveQuery({
      client: db.$client,
      read: dependencies => {
        const readDb = makeContractReadDb({
          db,
          models,
          aggregateModels,
          serviceModels,
          dependencies,
        });
        const program =
          'key' in props ? props.query(readDb, props.key) : props.query(readDb);
        const exit = runSynchronousExit(program, Effect.runSyncExit);
        if (Exit.isSuccess(exit)) return exit.value;
        if (isSoleAsyncSuspension(exit.cause)) {
          throw makeZerospinError('program-must-be-synchronous');
        }
        throw Cause.squash(exit.cause);
      },
    });
    // The key supplies changing inputs to the authored callback.
  }, [db, models, aggregateModels, serviceModels, session, stableKey]); // oxlint-disable-line eslint-plugin-react-hooks/exhaustive-deps

  useEffect(() => live.subscribe(), [live]);
  const { data, updatedAt, failure } = useStore(live.store);
  if (failure !== null) throw failure.error;
  return { data, updatedAt };
}
