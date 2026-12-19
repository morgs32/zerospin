'use client';

import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  readConnectedUser,
  selectConnectedUser,
  subscribeConnectedUser,
  type IConnectedUserAuth,
  type IConnectedUserBinding,
  type IConnectedUserSelection,
} from '@zerospin/browser/connectedUser';
import { makeZerospinError } from '@zerospin/error';

const ConnectedUserContext = createContext<
  IConnectedUserBinding | null | undefined
>(undefined);

interface IConnectedUserProviderProps {
  auth?: IConnectedUserAuth;
  children: ReactNode;
}

export function ConnectedUserProvider(props: IConnectedUserProviderProps) {
  // Remount the selection gate immediately when the application declares another user or mode.
  return (
    <ConnectedUserSelection
      key={props.auth ? 'online:' + props.auth.userId : 'offline'}
      {...props}
    />
  );
}

function ConnectedUserSelection({
  auth,
  children,
}: IConnectedUserProviderProps) {
  const userId = auth?.userId;
  const [selection, setSelection] = useState<IConnectedUserSelection>();
  const [failure, setFailure] = useState<Error>();
  const credentials = useRef(auth?.getCredentials);
  useLayoutEffect(() => {
    // Child disposal can still request the last credentials for this keyed user.
    credentials.current = auth?.getCredentials;
  }, [auth?.getCredentials]);

  useLayoutEffect(() => {
    let mounted = true;
    let attempt = 0;
    const observe = (pending: Promise<IConnectedUserSelection>) => {
      const current = ++attempt;
      void pending.then(
        saved => {
          if (mounted && current === attempt) setSelection(saved);
        },
        error => {
          if (mounted && current === attempt) {
            setFailure(
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        },
      );
    };
    const unsubscribe = subscribeConnectedUser(() => {
      setSelection(undefined);
      observe(readConnectedUser());
    });
    observe(
      userId === undefined ? readConnectedUser() : selectConnectedUser(userId),
    );
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [userId]);

  const binding = useMemo((): IConnectedUserBinding | null => {
    if (selection?.userId == null) return null;
    return {
      userId: selection.userId,
      revision: selection.revision,
      ...(userId === undefined
        ? {}
        : {
            getCredentials: () => {
              if (!credentials.current) {
                throw makeZerospinError('session-credentials-required');
              }
              return credentials.current();
            },
          }),
    };
  }, [selection?.userId, selection?.revision, userId]);

  if (failure) throw failure;
  if (!selection || (userId !== undefined && selection.userId !== userId)) {
    return null;
  }
  return (
    <ConnectedUserContext.Provider value={binding} key={selection.revision}>
      {children}
    </ConnectedUserContext.Provider>
  );
}

export function useConnectedUserBinding() {
  const binding = useContext(ConnectedUserContext);
  if (binding === undefined) {
    throw makeZerospinError('connected-user-provider-missing');
  }
  return binding;
}

export function useConnectedUser(): { userId: string } | null {
  const binding = useConnectedUserBinding();
  return useMemo(
    () => (binding === null ? null : { userId: binding.userId }),
    [binding],
  );
}
