import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

/*
 * Owner fanout waits for projection commit. Only a full pending outbox
 * requires publication before this page can make progress.
 *
 * 1. Attempt the projection transaction.
 * 2. Publish the previously committed prefix on capacity refusal.
 * 3. Retry the original page once.
 */
export function receiveProjectionPage<E, R, D, S>(props: {
  apply: Effect.Effect<void, E, R>;
  outbox: {
    drain(index: number): Effect.Effect<void, D, S>;
  };
  currentIndex(): number;
}) {
  const { apply, outbox } = props;
  return Effect.gen(function* () {

    // 1 — Oversized pages and invalid commands cannot be fixed by draining.
    const applied = yield* Effect.result(apply);
    if (applied._tag === 'Success') return;
    const { failure } = applied;
    if (
      typeof failure !== 'object' ||
      failure === null ||
      !('code' in failure) ||
      (failure.code !== 'projection-publication-backlog-full' &&
        failure.code !== 'service-projection-publication-backlog-full')
    ) {
      return yield* Effect.fail(failure);
    }

    // 2 — Keep the original capacity error if delivery fails. Preserve interruption.
    const drained = yield* Effect.exit(outbox.drain(props.currentIndex()));
    if (Exit.isFailure(drained)) {
      if (Cause.hasInterrupts(drained.cause)) {
        return yield* Effect.failCause(drained.cause);
      }
      return yield* Effect.fail(failure);
    }

    // 3 — Another capacity race returns to source recovery.
    yield* apply;
  });
}
