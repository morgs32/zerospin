import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

export function evaluationClock(
  live: Clock.Clock,
  first: number,
  next: number,
): Clock.Clock {
  let millis = first;
  const nanos = () => BigInt(millis) * 1_000_000n;
  return {
    ...live,
    currentTimeMillisUnsafe: () => millis,
    currentTimeMillis: Effect.sync(() => {
      const sampled = millis;
      millis = next;
      return sampled;
    }),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
  };
}

export function makeTimeProbe() {
  const times: { phase: string; millis: number }[] = [];
  const sample = (phase: string) =>
    Effect.map(Clock.currentTimeMillis, millis => {
      times.push({ phase, millis });
      return millis;
    });
  return { times, sample };
}
