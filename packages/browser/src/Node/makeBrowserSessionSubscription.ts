import type { IAggregateNodeSnapshot } from '@zerospin/core/AggregateNode/AggregateNode';
import { sessionNodeState } from '@zerospin/core/Node/sessionNodeState';
import type {
  INodeStream,
  INodeSubscriber,
  INodeSubscriptionEnd,
} from '@zerospin/core/Node/types';
import { makeZerospinError } from '@zerospin/error';

export type IBrowserNodeSink<STREAM extends INodeStream> = Required<
  Pick<INodeSubscriber<STREAM>, 'view' | 'reset'>
> & { failed(): Promise<void> };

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
    async subscribe<
      REQUEST,
      SINK extends Disposable & { failed(): PromiseLike<void> },
    >(
      request: REQUEST,
      retain: () => SINK,
      acquire: (
        request: REQUEST,
        retained: SINK,
        isActive: () => boolean,
        signal: AbortSignal,
      ) => Promise<{ detach(): void; closed: Promise<INodeSubscriptionEnd> }>,
    ) {
      current?.close();
      const retained = retain();
      const attaching = new AbortController();
      let closed = false;
      let unsubscribe: (() => void) | undefined;
      const subscription = {
        close() {
          if (closed) return;
          closed = true;
          if (current === subscription) current = undefined;
          try {
            attaching.abort();
            unsubscribe?.();
          } finally {
            retained[Symbol.dispose]();
          }
        },
      };
      current = subscription;
      try {
        const lease = await acquire(
          request,
          retained,
          () => !closed && current === subscription,
          attaching.signal,
        );
        if (closed) {
          lease.detach();
          return;
        }
        unsubscribe = lease.detach;
        // Acquisition covers the first snapshot. Later failures retire this sink too.
        void lease.closed
          .then(async end => {
            if (closed) return;
            try {
              if (end._tag === 'Failed') await retained.failed();
            } finally {
              subscription.close();
            }
          })
          .catch(() => subscription.close());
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
