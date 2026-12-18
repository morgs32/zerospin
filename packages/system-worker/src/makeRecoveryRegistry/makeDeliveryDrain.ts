import type * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import type * as ManagedRuntime from 'effect/ManagedRuntime';

import type { IWorkerInvocationRunner } from '../runWorkerInvocation/runWorkerInvocation.js';

import type { IRecoveryRegistry } from './makeRecoveryRegistry.js';

/** A caller owns only its prefix wait. The Repo owns the single delivery attempt. */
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
