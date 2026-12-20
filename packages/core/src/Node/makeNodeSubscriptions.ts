import { makeZerospinError } from '@zerospin/error';

import { coalesceNodeDeltas } from './coalesceNodeDeltas.ts';
import type { makeNodeSqlGate } from './makeNodeSqlGate.ts';
import { assertRequestedCoverage } from './NodeCommandCoverage.ts';
import { sessionNodeState } from './sessionNodeState.ts';
import type {
  INodeDelivery,
  INodeDelta,
  INodePublication,
  INodeStream,
  INodeSubscriber,
  INodeSubscriptionEnd,
} from './types.ts';

type ILease<STREAM extends INodeStream> = {
  subscriber: INodeSubscriber<STREAM>;
  closed: boolean;
  sending: boolean;
  // Inclusive end of all scheduled work. Undefined withdraws this lease from publication until capture.
  throughNodeIndex: number | undefined;
  pending: INodeDelta<STREAM> | undefined;
  generation: number;
  retired: ReturnType<typeof Promise.withResolvers<void>>;
  end: ReturnType<typeof Promise.withResolvers<INodeSubscriptionEnd>>;
  ready: ReturnType<typeof Promise.withResolvers<void>>;
};

/*
 * The Node serializes capture and committed publications under its SQL gate.
 * Each subscriber installs independently and holds at most one pending delta.
 * Reset invalidates the generation before any replacement can start.
 */
export function makeNodeSubscriptions<STREAM extends INodeStream>(source: {
  gate: Pick<ReturnType<typeof makeNodeSqlGate>, 'run' | 'drain'>;
  // Runs under gate.run(). Read projection, progress and exact requested coverage in one transaction.
  capture(requests: readonly STREAM['command'][]): Promise<STREAM['snapshot']>;
}) {
  const leases = new Set<ILease<STREAM>>();
  const tasks = new Set<Promise<void>>();
  let closed = false;
  let resetPause: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let preparingReset: Promise<() => void> | undefined;
  let preservingReset = false;

  function retire(lease: ILease<STREAM>, end: INodeSubscriptionEnd) {
    lease.closed = true;
    discardPendingDelivery(lease);
    lease.retired.resolve();
    lease.ready.reject(
      end._tag === 'Failed'
        ? end.cause
        : makeZerospinError('node-tab-detached'),
    );
    lease.end.resolve(end);
    leases.delete(lease);
  }

  function discardPendingDelivery(lease: ILease<STREAM>) {
    lease.throughNodeIndex = undefined;
    lease.pending = undefined;
  }

  function fenceDeliveries() {
    for (const lease of leases) {
      discardPendingDelivery(lease);
      lease.retired.resolve();
      lease.retired = Promise.withResolvers<void>();
      lease.generation += 1;
    }
  }

  function capture(lease: ILease<STREAM>, generation: number) {
    return source.gate.run(
      async (): Promise<INodeDelivery<STREAM> | undefined> => {
        if (lease.closed || lease.generation !== generation) return;
        const requests = [...lease.subscriber.requests()];
        const snapshot = await source.capture(requests);
        assertRequestedCoverage(requests, snapshot.commandCoverage);
        if (lease.closed || lease.generation !== generation) return;
        // Register the live tail before another commit can leave the SQL gate.
        lease.throughNodeIndex = snapshot.nodeIndex;
        return {
          ...snapshot,
          state: sessionNodeState(snapshot.state, lease.subscriber.sessionId),
          _tag: 'Snapshot',
          generation,
        };
      },
    );
  }

  async function deliver(lease: ILease<STREAM>) {
    const generation = lease.generation;
    try {
      while (
        !lease.closed &&
        generation === lease.generation &&
        resetPause === undefined
      ) {
        let delivery: INodeDelivery<STREAM> | undefined;
        if (lease.throughNodeIndex === undefined) {
          delivery = await capture(lease, generation);
        } else if (lease.pending) {
          delivery = {
            ...lease.pending,
            state: sessionNodeState(
              lease.pending.state,
              lease.subscriber.sessionId,
            ),
            _tag: 'Delta',
            generation,
          };
          lease.pending = undefined;
          // The commit queues the delta before leaving gate.run(). Only this sender
          // waits for that turn to finish. Later commits build a separate tail.
          await source.gate.drain();
        } else {
          return;
        }
        if (!delivery || lease.closed || generation !== lease.generation) {
          return;
        }

        const result = await Promise.race([
          lease.retired.promise,
          lease.subscriber.view(delivery),
        ]);
        if (lease.closed || generation !== lease.generation) return;
        lease.retired = Promise.withResolvers<void>();
        if (result === 'gap') {
          if (delivery._tag === 'Snapshot') {
            throw makeZerospinError('session-node-index-gap');
          }
          discardPendingDelivery(lease);
        } else {
          lease.ready.resolve();
        }
      }
    } catch (cause) {
      if (generation === lease.generation && !lease.closed) {
        retire(lease, { _tag: 'Failed', cause });
      }
    } finally {
      lease.sending = false;
      if (lease.throughNodeIndex === undefined || lease.pending) {
        schedule(lease);
      }
    }
  }

  function schedule(lease: ILease<STREAM>) {
    if (closed || lease.closed || lease.sending || resetPause !== undefined) {
      return;
    }
    lease.sending = true;
    const task = deliver(lease);
    tasks.add(task);
    void task.finally(() => tasks.delete(task));
  }

  return {
    // Register after the original commits, before projection or queue limits
    // can turn a delta into a snapshot. A destructive reset retires that input.
    trackOriginal(command: STREAM['command']) {
      if (preparingReset !== undefined && !preservingReset) return;
      for (const lease of leases) {
        if (lease.subscriber.sessionId !== command.sessionId) continue;
        try {
          lease.subscriber.trackOwnCommand?.(command);
        } catch (cause) {
          retire(lease, { _tag: 'Failed', cause });
        }
      }
    },
    // After a failed projection the durable tail has no matching delta. Keep the generation
    // and any delivery in flight, then replace each backlog at the next capture.
    resnapshot() {
      for (const lease of leases) {
        discardPendingDelivery(lease);
        schedule(lease);
      }
    },
    // A claimed local failure withdraws delivery synchronously; reset later performs tab acknowledgements.
    suspend() {
      if (closed || resetPause !== undefined) return;
      resetPause = Promise.withResolvers<void>();
      fenceDeliveries();
    },
    resume() {
      if (preparingReset !== undefined) return;
      const pause = resetPause;
      resetPause = undefined;
      pause?.resolve();
      for (const lease of leases) schedule(lease);
    },
    async subscribe(
      subscriber: INodeSubscriber<STREAM>,
      attaching?: AbortSignal,
    ) {
      if (attaching?.aborted) throw makeZerospinError('node-tab-detached');
      const lease: ILease<STREAM> = {
        subscriber,
        closed: false,
        sending: false,
        throughNodeIndex: undefined,
        pending: undefined,
        generation: 0,
        retired: Promise.withResolvers<void>(),
        ready: Promise.withResolvers<void>(),
        end: Promise.withResolvers<INodeSubscriptionEnd>(),
      };
      const detach = () => retire(lease, { _tag: 'Detached' });
      attaching?.addEventListener('abort', detach, { once: true });
      try {
        while (resetPause) {
          await Promise.race([resetPause.promise, lease.ready.promise]);
        }
        if (closed) throw makeZerospinError('node-closed');
        if (!lease.closed) {
          leases.add(lease);
          schedule(lease);
        }
        await lease.ready.promise;
        return { detach, closed: lease.end.promise };
      } finally {
        attaching?.removeEventListener('abort', detach);
      }
    },
    prepareReset: function prepareReset(
      signal?: AbortSignal,
      preservePending = false,
    ): Promise<() => void> {
      if (closed) return Promise.reject(makeZerospinError('node-closed'));
      if (signal?.aborted) {
        return Promise.reject(makeZerospinError('node-tab-detached'));
      }
      if (preparingReset !== undefined) {
        if (!preservePending && preservingReset) {
          preservingReset = false;
          const previous = preparingReset;
          preparingReset = previous.then(async release => {
            preparingReset = undefined;
            try {
              // A fresh producer needs stronger tab acknowledgement without reopening delivery.
              return await prepareReset(signal, false);
            } catch (error) {
              release();
              throw error;
            }
          });
        }
        return preparingReset;
      }
      preservingReset = preservePending;
      const pause = resetPause ?? Promise.withResolvers<void>();
      resetPause = pause;
      const release = () => {
        if (resetPause !== pause) return;
        resetPause = undefined;
        preparingReset = undefined;
        preservingReset = false;
        pause.resolve();
        for (const lease of leases) schedule(lease);
      };
      fenceDeliveries();
      preparingReset = Promise.all(
        [...leases].map(async lease => {
          if (lease.closed) return;
          if (lease.subscriber.reset === undefined) {
            throw makeZerospinError('node-reset-attachment-unsupported');
          }
          let deadline: ReturnType<typeof setTimeout> | undefined;
          let aborted: (() => void) | undefined;
          try {
            await Promise.race([
              Promise.resolve().then(() =>
                lease.closed
                  ? undefined
                  : lease.subscriber.reset?.({
                      preservePending,
                      generation: lease.generation,
                    }),
              ),
              lease.retired.promise,
              new Promise<never>((_, reject) => {
                deadline = setTimeout(
                  () =>
                    reject(makeZerospinError('node-reset-attachment-timeout')),
                  15_000,
                );
              }),
              new Promise<never>((_, reject) => {
                aborted = () => reject(makeZerospinError('node-tab-detached'));
                signal?.addEventListener('abort', aborted, { once: true });
                if (signal?.aborted) aborted();
              }),
            ]);
            if (closed) throw makeZerospinError('node-closed');
          } finally {
            clearTimeout(deadline);
            if (aborted !== undefined) {
              signal?.removeEventListener('abort', aborted);
            }
          }
        }),
      ).then(
        () => release,
        cause => {
          release();
          throw cause;
        },
      );
      return preparingReset;
    },
    // Call after transaction commit, still inside the same gate.run() that ordered the write.
    publish(publication: INodePublication<STREAM>) {
      for (const lease of leases) {
        if (lease.throughNodeIndex === undefined) continue;
        if (
          lease.throughNodeIndex !== publication.afterNodeIndex ||
          publication.nodeIndex < publication.afterNodeIndex
        ) {
          discardPendingDelivery(lease);
          schedule(lease);
          continue;
        }
        try {
          lease.pending = coalesceNodeDeltas(
            lease.pending,
            publication,
            lease.subscriber,
          );
        } catch (cause) {
          retire(lease, { _tag: 'Failed', cause });
          continue;
        }
        lease.throughNodeIndex = lease.pending?.nodeIndex;
        schedule(lease);
      }
    },
    cancel() {
      closed = true;
      for (const lease of leases) {
        retire(lease, { _tag: 'Detached' });
      }
      resetPause?.resolve();
      resetPause = undefined;
    },
    async drainLocalTasks() {
      while (tasks.size > 0) await Promise.allSettled([...tasks]);
    },
  };
}
