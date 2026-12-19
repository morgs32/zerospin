import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Queue from 'effect/Queue';

import type { IFanoutSubscriber } from './makeFanoutQueueStorage.js';

/**
 * Each source pass offers a fixed prefix to independent subscribers.
 * Failures isolate one recipient for this pass and leave its cursor retryable.
 *
 * 1. Capture one delivery boundary.
 * 2. Fill available slots with eligible subscribers.
 * 3. Collect completions without cancelling siblings.
 */
export const runFanoutDeliveries = <IDENTITY, R>(props: {
  concurrency: number;
  readTip(): number;
  eligible(
    tip: number,
    excluded: ReadonlySet<IDENTITY>,
    limit: number,
  ): readonly IFanoutSubscriber<IDENTITY>[];
  deliver(
    subscriber: IFanoutSubscriber<IDENTITY>,
    boundary: number,
  ): Effect.Effect<void, unknown, R>;
}) => {
  const readTip = props.readTip.bind(props);
  const eligible = props.eligible.bind(props);
  const deliver = props.deliver.bind(props);
  const { concurrency } = props;
  return Effect.gen(function* () {
    const pending = new Set<IDENTITY>();
    const failed = new Set<IDENTITY>();
    const completions = yield* Queue.make<{
      identity: IDENTITY;
      exit: Exit.Exit<void, unknown>;
    }>();

    // 1 — New work arriving during the pass belongs to a later drain iteration.
    const boundary = readTip();
    let failure: Cause.Cause<unknown> | undefined;
    return yield* Effect.gen(function* () {
      for (;;) {

        // 2 — Exclude failed and in-flight identities before limiting the query.
        // Otherwise one blocked recipient can starve later subscribers.
        const excluded = new Set([...pending, ...failed]);
        const availableSlots = concurrency - pending.size;
        const subscribers =
          availableSlots === 0
            ? []
            : eligible(boundary, excluded, availableSlots);
        for (const subscriber of subscribers) {
          pending.add(subscriber.identity);
          yield* Effect.suspend(() => deliver(subscriber, boundary)).pipe(
            Effect.onExit(exit =>
              Queue.offer(completions, { identity: subscriber.identity, exit }),
            ),
            Effect.forkScoped,
          );
        }

        // 3 — Keep each failure for the caller and let healthy recipients finish.
        // The next pass will reconsider every pending identity.
        if (pending.size === 0) return failure;
        for (const completion of yield* Queue.takeAll(completions)) {
          pending.delete(completion.identity);
          if (Exit.isFailure(completion.exit)) {
            failed.add(completion.identity);
            failure =
              failure === undefined
                ? completion.exit.cause
                : Cause.combine(failure, completion.exit.cause);
          }
        }
      }
    }).pipe(
      Effect.catchCause(cause =>
        Effect.failCause(
          failure === undefined ? cause : Cause.combine(failure, cause),
        ),
      ),
    );
  });
};
