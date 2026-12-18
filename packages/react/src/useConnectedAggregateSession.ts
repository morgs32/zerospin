'use client';

import {
  makeConnectedAggregateSession,
  type IConnectedAggregateSessionInputs,
} from '@zerospin/browser/makeConnectedAggregateSession';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import type { IAnyError } from '@zerospin/error';
import type { Layer } from 'effect';

import type {
  IManagedSession,
  ISessionObservers,
  ISessionOptions,
} from './managedSession/types.js';
import { useConnectedSessionOptions } from './managedSession/useConnectedSessionOptions.js';
import { useManagedSession } from './managedSession/useManagedSession.js';

export function useConnectedAggregateSession<
  const D extends IAggregateSessionDefinition,
  L extends Layer.Layer<never, IAnyError, never>,
>(
  definition: D,
  options: ISessionOptions<
    Omit<IConnectedAggregateSessionInputs<D, L>, 'connectedUser'>
  >,
  observers?: ISessionObservers,
): IManagedSession<ReturnType<typeof makeConnectedAggregateSession<D, L>>> & {
  readonly grantId: string | undefined;
} {
  const inputs = useConnectedSessionOptions(options, observers);
  const managed = useManagedSession({
    definition,
    options: inputs,
    observers,
    makeSession: current =>
      makeConnectedAggregateSession<D, L>({ ...current, definition }),
  });
  return {
    ...managed,
    grantId: managed.session?.store.getState().initialized?.grantId,
  };
}
