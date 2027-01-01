import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';

/** Evaluate synchronous command decisions at the bound command time while keeping elapsed timing live. */
export const withCommandEvaluationClock = <A, E, R>(
  program: Effect.Effect<A, E, R>,
  at: Date,
) =>
  Clock.clockWith(liveClock => {
    const millis = at.getTime();
    const nanos = BigInt(millis) * 1_000_000n;
    return Effect.provideService(program, Clock.Clock, {
      currentTimeMillisUnsafe: () => millis,
      currentTimeMillis: Effect.succeed(millis),
      currentTimeNanosUnsafe: () => nanos,
      currentTimeNanos: Effect.succeed(nanos),
      monotonicTimeNanosUnsafe: () => liveClock.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: liveClock.monotonicTimeNanos,
      sleep: duration => liveClock.sleep(duration),
    });
  });

/** Run local Actor evaluation with the recorded clock and without owner services. */
export function withLocalEvaluationContext<A, E, R>(
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E> {
  return program.pipe(
    Effect.updateContext<never, R>(context =>
      Context.makeUnsafe(
        new Map([[Clock.Clock.key, Context.get(context, Clock.Clock)]]),
      ),
    ),
  );
}
