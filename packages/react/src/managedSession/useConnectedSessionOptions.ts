'use client';

import { useLayoutEffect, useMemo, useRef } from 'react';

import type { IConnectedUserBinding } from '@zerospin/browser/connectedUser';
import * as Effect from 'effect/Effect';

import { useConnectedUserBinding } from '../ConnectedUserProvider.js';

import type { ISessionObservers, ISessionOptions } from './types.js';

export function useConnectedSessionOptions<INPUTS extends object>(
  options: ISessionOptions<INPUTS>,
  observers?: ISessionObservers,
): (INPUTS & { connectedUser: IConnectedUserBinding }) | null {
  const binding = useConnectedUserBinding();
  const onFailure = useRef(observers?.onFailure);
  useLayoutEffect(() => {
    onFailure.current = observers?.onFailure;
    return () => {
      onFailure.current = undefined;
    };
  }, [observers?.onFailure]);

  const connectedUser = useMemo(() => {
    const credentials = binding?.getCredentials;
    if (!binding || !credentials) return binding;
    return {
      ...binding,
      getCredentials: () =>
        Effect.suspend(credentials).pipe(
          Effect.tapError(error =>
            Effect.sync(() => onFailure.current?.(error)),
          ),
        ),
    };
  }, [binding]);
  const inputs = typeof options === 'function' ? options() : options;
  return inputs && connectedUser ? { ...inputs, connectedUser } : null;
}
