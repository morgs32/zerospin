'use client';

import {
  makeConnectedServiceSession,
  type IConnectedServiceSessionInputs,
} from '@zerospin/browser/makeConnectedServiceSession';
import type { IServiceSessionDefinition } from '@zerospin/core/serviceSession/types';
import type { IAnyError } from '@zerospin/error';
import type { Layer } from 'effect';

import type {
  ISessionObservers,
  ISessionOptions,
} from './managedSession/types.js';
import { useConnectedSessionOptions } from './managedSession/useConnectedSessionOptions.js';
import { useManagedSession } from './managedSession/useManagedSession.js';

export function useConnectedServiceSession<
  const D extends IServiceSessionDefinition,
  L extends Layer.Layer<never, IAnyError, never>,
>(
  definition: D,
  options: ISessionOptions<
    Omit<IConnectedServiceSessionInputs<D, L>, 'connectedUser'>
  >,
  observers?: ISessionObservers,
) {
  const inputs = useConnectedSessionOptions(options, observers);
  return useManagedSession({
    definition,
    options: inputs,
    observers,
    makeSession: current =>
      makeConnectedServiceSession<D, L>({ ...current, definition }),
  });
}
