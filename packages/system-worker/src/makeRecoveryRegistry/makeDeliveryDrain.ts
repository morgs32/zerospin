import type * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import type * as ManagedRuntime from 'effect/ManagedRuntime';

import type { IWorkerInvocationRunner } from '../runWorkerInvocation/runWorkerInvocation.js';

import type { IRecoveryRegistry } from './makeRecoveryRegistry.js';

/**
 * Explicit waits and the Repo alarm share one active drain. Cancelling a
 * caller releases its wait without interrupting durable delivery.
 *
 * 1. Track callers by their requested prefix.
 * 2. Prioritize the earliest requested boundary.
 * 3. Register recovery and join callers to the drain.
 */
export function makeDeliveryDrain<E, R>(props: {
  name: string;
  recoveryRegistry: IRecoveryRegistry;
  managedRuntime: ManagedRuntime.ManagedRuntime<R, unknown>;
  runInvocation: IWorkerInvocationRunner;
  background?: (promise: Promise<unknown>) => void;
  pending(throughIndex?: number): boolean;
  deliver(
    acknowledged: () => void,
    throughIndex: number | undefined,
    failed: (cause: Cause.Cause<E>) => void,
  ): Effect.Effect<void, E, R>;
}) {
  const {
    name,
    recoveryRegistry,
    managedRuntime,
    runInvocation,
    background,
    pending,
    deliver,
  } = props;

  // 1 — A later row may still be pending when a smaller wait is satisfied.
  // Recheck durable coverage after each acknowledgement.
  const waiters = new Map<
    (result: Effect.Effect<void, E>) => void,
    number | undefined
  >();
  let live = false;
  let failure: { cause: Cause.Cause<E>; retryAt: number } | undefined;

  const acknowledged = () => {
    for (const [resume, through] of waiters) {
      if (!pending(through)) {
        waiters.delete(resume);
        resume(Effect.void);
      }
    }
  };
  const failed = (cause: Cause.Cause<E>) => {
    // A fanout recipient can fail while a healthy sibling is still in flight.
    if (failure) return;
    failure = { cause, retryAt: Date.now() + 1_000 };
    for (const resume of waiters.keys()) resume(Effect.failCause(cause));
    waiters.clear();
  };

  // 2 — Recompute after every pass so a short wait need not follow the tip.
  // Only the running drain owns the delivery attempt.
  const run = Effect.gen(function* () {
    while (pending()) {
      let first: number | undefined;
      for (const through of waiters.values()) {
        if (through !== undefined && (first === undefined || through < first)) {
          first = through;
        }
      }
      yield* deliver(acknowledged, first, failed);
      acknowledged();
    }
  }).pipe(
    Effect.onExit(exit =>
      Effect.sync(() => {
        live = false;
        if (Exit.isFailure(exit)) {
          failed(exit.cause);
        } else {
          acknowledged();
          if (waiters.size) start();
        }
      }),
    ),
  );

  function start() {
    if (live || (failure && Date.now() < failure.retryAt)) return;
    live = true;
    failure = undefined;
    const settled = managedRuntime.runPromiseExit(runInvocation(run));
    background?.(settled);
  }

  // 3 — A live attempt still needs an alarm if this instance disappears.
  // Check coverage before returning a cached failure during cooldown.
  recoveryRegistry.registerDrain(name, () => live || pending(), start);

  return (throughIndex?: number) =>
    Effect.callback<void, E>(resume => {
      if (!pending(throughIndex)) {
        resume(Effect.void);
        return;
      }
      if (failure && (live || Date.now() < failure.retryAt)) {
        resume(Effect.failCause(failure.cause));
        return;
      }
      waiters.set(resume, throughIndex);
      start();
      return Effect.sync(() => {
        waiters.delete(resume);
      });
    });
}
