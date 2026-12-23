import type { IOutboxQueue } from '@zerospin/core/outbox/IOutboxQueue';
import type { IOutboxSubscriber } from '@zerospin/core/outbox/IOutboxSubscriber';
import { makeOutboxDelivery } from '@zerospin/core/outbox/makeOutboxDelivery';
import type { ISessionFailureReporter } from '@zerospin/core/sessionFailure/types';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import type * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';

import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { isBrowserOffline } from '../Node/isBrowserOffline.ts';
import { nodeRpcErrorFor } from '../Node/nodeRpcErrorFor.ts';

import type { makeOutboxSubscriber } from './makeOutboxSubscriber.ts';

type IStagedCommandReceiveFailure = Extract<
  Awaited<
    ReturnType<ReturnType<typeof makeOutboxSubscriber<unknown>>['receive']>
  >['result'],
  { _tag: 'Failure' }
>['failure'];

export type IStagedCommandAttachment<ROW> = {
  subscriber(): PromiseLike<
    IOutboxSubscriber<
      IOutboxQueue<'stagedCommandOutbox', NoInfer<ROW>, void>,
      IStagedCommandReceiveFailure
    >
  >;
  isCurrent(): boolean;
};

/*
 * A session's stagedCommandOutbox delivers one original at a time to the
 * current Node attachment. Transport completion selects the next original.
 * Only installed coverage retires a prediction and releases its waiters.
 */
export const makeSessionCommandHandoff = <
  STORED extends {
    commandName: string;
    sessionIndex: number;
  },
  ROW extends { sessionId: string; sessionIndex: number },
  R = never,
>(props: {
  readPending(): readonly STORED[];
  prepare(row: STORED): Effect.Effect<ROW, IAnyError, R>;
  attachment(): IStagedCommandAttachment<NoInfer<ROW>> | null;
  reportFailure: ISessionFailureReporter;
  isActive(): boolean;
  context: Context.Context<R>;
  originating(row: STORED): void;
  changed(): void;
  recover?: Effect.Effect<void, never, R> | undefined;
}) => {
  const reportFailure = props.reportFailure.bind(props);
  const {
    readPending,
    prepare,
    attachment: getAttachment,
    isActive,
    context,
    originating,
    changed,
    recover,
  } = props;
  return Effect.gen(function* () {
    const observed = new Set<number>();
    const waiters = new Map<
      number,
      Set<ReturnType<typeof Promise.withResolvers<void>>>
    >();
    let waking = Deferred.makeUnsafe<void>();
    let disposed = false;
    let replaced = Deferred.makeUnsafe<void>();
    let submittedThrough = 0;
    let selected: IStagedCommandAttachment<ROW> | null = null;
    const active = () => !disposed && isActive();
    const installed = (sessionIndex: number) => {
      observed.delete(sessionIndex);
      const listeners = waiters.get(sessionIndex);
      if (!listeners) return;
      waiters.delete(sessionIndex);
      for (const listener of listeners) listener.resolve();
    };
    const releaseSubscriber = (subscriber: object) => {
      if (Symbol.dispose in subscriber) {
        const dispose = subscriber[Symbol.dispose];
        if (typeof dispose === 'function') dispose.call(subscriber);
      }
    };
    const delivery = makeOutboxDelivery({
      name: 'stagedCommandOutbox',
      retryTransport: isBrowserOffline,
      isActive: active,
      hasPending: () =>
        readPending().some(row => row.sessionIndex > submittedThrough),
      readPage: (throughIndex?: number) => {
        if (!selected?.isCurrent()) {
          selected = getAttachment();
          submittedThrough = 0;
        }
        return readPending()
          .filter(
            row =>
              row.sessionIndex > submittedThrough &&
              (throughIndex === undefined || row.sessionIndex <= throughIndex),
          )
          .slice(0, 1)
          .map(row => ({ row, index: row.sessionIndex }));
      },
      prepare: rows => Effect.forEach(rows, prepare),
      subscriber: () =>
        Effect.tryPromise({
          try: async signal => {
            const attachment = selected;
            if (!attachment?.isCurrent()) {
              throw makeZerospinError('outbox-source-replaced');
            }
            const acquiring = Promise.resolve(attachment.subscriber());
            try {
              const subscriber = await awaitConnectionStep(acquiring, signal);
              if (
                !active() ||
                selected !== attachment ||
                !attachment.isCurrent()
              ) {
                throw makeZerospinError('outbox-source-inactive');
              }
              return subscriber;
            } catch (error) {
              void acquiring
                .then(releaseSubscriber, () => undefined)
                .catch(() => undefined);
              throw error;
            }
          },
          catch: nodeRpcErrorFor([
            'outbox-source-replaced',
            'outbox-source-inactive',
            'node-connection-unavailable',
          ]),
        }),
      release: releaseSubscriber,
      // A successful transport advances only this attachment's send cursor.
      // Installation may already have removed the row from readPending().
      acknowledge: page =>
        Effect.gen(function* () {
          if (!selected?.isCurrent()) {
            return yield* makeZerospinError('outbox-source-inactive');
          }
          submittedThrough = page[0]!.index;
        }),
    });
    const rejectPending = (error: unknown) => {
      for (const listeners of waiters.values()) {
        for (const listener of listeners) {
          listener.reject(error);
        }
      }
      waiters.clear();
    };

    /*
     * Keep journal recovery and live handoff in the same scoped delivery loop.
     * 1. Wait for work on a usable attachment.
     * 2. Recover earlier originals before draining the live replica.
     * 3. Reject retired replies and propagate unexpected failures.
     */
    const pump = Effect.gen(function* () {
      while (!disposed) {
        // 1 — Replace the consumed signal before any later work can wake this loop.
        const ready = waking;
        yield* Deferred.await(ready);
        if (waking === ready) waking = Deferred.makeUnsafe<void>();
        if (!active()) {
          rejectPending(makeZerospinError('outbox-source-inactive'));
          continue;
        }
        // A first view can stage commands before attachment subscription finishes.
        // Reconnection wakes this pump after the attachment becomes available.
        if (getAttachment() === null) continue;

        // 2 — Submit in order without waiting for Node coverage.
        const attachmentReplaced = replaced;
        const exit = yield* Effect.exit(
          Effect.raceFirst(
            Effect.fn('drainSessionCommandHandoff')(function* () {
              if (recover) yield* recover;
              yield* delivery.drain();
            })(),
            Deferred.await(attachmentReplaced),
          ),
        );

        // 3 — A failed old delivery cannot fail the replacement session.
        if (
          attachmentReplaced !== replaced ||
          (selected && !selected.isCurrent())
        ) {
          continue;
        }
        if (Exit.isFailure(exit)) {
          const failure = Cause.squash(exit.cause);
          const code =
            failure instanceof Error && 'code' in failure ? failure.code : null;
          const retired =
            code === 'outbox-source-inactive' ||
            code === 'outbox-source-replaced';
          const offline =
            isBrowserOffline() &&
            (code === 'node-connection-unavailable' ||
              code === 'outbox-delivery-unavailable' ||
              code === 'node-backend-timeout' ||
              code === 'node-backend-unreachable');
          if (
            Cause.hasDies(exit.cause) ||
            (active() &&
              !Cause.hasInterruptsOnly(exit.cause) &&
              !retired &&
              !offline)
          ) {
            reportFailure({ origin: 'session', error: exit.cause });
            rejectPending(failure);
            return yield* Effect.failCause(exit.cause);
          }
          rejectPending(failure);
          if (Cause.hasInterruptsOnly(exit.cause)) {
            return yield* Effect.failCause(exit.cause);
          }
        }
      }
    });
    const fiber = yield* Effect.forkScoped(pump.pipe(Effect.provide(context)));
    const dispose = Effect.gen(function* () {
      if (!disposed) {
        disposed = true;
        rejectPending(makeZerospinError('outbox-source-inactive'));
      }
      yield* Fiber.interrupt(fiber);
    });
    yield* Effect.addFinalizer(() => dispose);
    const observe = () => {
      if (!active()) {
        return;
      }
      const pending = readPending();
      for (const row of pending) {
        if (observed.has(row.sessionIndex)) {
          continue;
        }
        observed.add(row.sessionIndex);
        originating(row);
      }
      changed();
      if (pending.length) Deferred.doneUnsafe(waking, Effect.void);
    };
    const wake = () => {
      if (active() && (recover || readPending().length)) {
        Deferred.doneUnsafe(waking, Effect.void);
      }
    };

    return {
      observe,
      installed,
      rejectPending,
      wake,
      pendingCount: () => (disposed ? 0 : readPending().length),
      waitForRetention: (id: number) => {
        if (!active()) {
          return Promise.reject(makeZerospinError('outbox-source-inactive'));
        }
        if (!readPending().some(row => row.sessionIndex === id)) {
          return Promise.resolve();
        }
        const waiter = Promise.withResolvers<void>();
        const listeners = waiters.get(id) ?? new Set();
        listeners.add(waiter);
        waiters.set(id, listeners);
        return waiter.promise;
      },
      reset: () => {
        Deferred.doneUnsafe(replaced, Effect.void);
        replaced = Deferred.makeUnsafe<void>();
        submittedThrough = 0;
        selected = null;
        observed.clear();
        rejectPending(makeZerospinError('outbox-source-replaced'));
      },
      dispose,
    };
  });
};
