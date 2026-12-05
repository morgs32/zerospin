import type { IAggregateNodeSnapshot } from '@zerospin/core/AggregateNode/AggregateNode';
import { makeZerospinError } from '@zerospin/error';

import { sessionNodeState } from './sessionNodeState.ts';

/** Own the retained sink from acquisition through replacement or disposal. */
export const makeBrowserSessionSubscription = () => {
  let current: { close(): void } | undefined;
  let sessionId: string | undefined;
  return {
    bindSession(id: string) {
      if (sessionId !== undefined && sessionId !== id) {
        throw makeZerospinError('node-subscription-session-mismatch');
      }
      sessionId = id;
    },
    stateForSession<S extends IAggregateNodeSnapshot['state']>(state: S) {
      return sessionNodeState(state, sessionId);
    },
    async subscribe<REQUEST, SINK extends Disposable>(
      request: REQUEST,
      retain: () => SINK,
      acquire: (
        request: REQUEST,
        retained: SINK,
        isActive: () => boolean,
      ) => Promise<() => void>,
    ) {
      current?.close();
      const retained = retain();
      let closed = false;
      let unsubscribe: (() => void) | undefined;
      const subscription = {
        close() {
          if (closed) return;
          closed = true;
          if (current === subscription) current = undefined;
          try {
            unsubscribe?.();
          } finally {
            retained[Symbol.dispose]();
          }
        },
      };
      current = subscription;
      try {
        const release = await acquire(
          request,
          retained,
          () => !closed && current === subscription,
        );
        if (closed) release();
        else unsubscribe = release;
      } catch (error) {
        subscription.close();
        throw error;
      }
    },
    dispose() {
      current?.close();
    },
  };
};
