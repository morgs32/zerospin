import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

/** A byte stream carries the caller's lifetime across native RPC. */
export function makeCallerLifetime(signal: AbortSignal) {
  let close: (() => void) | undefined;
  function end() {
    signal.removeEventListener('abort', end);
    close?.();
    close = undefined;
  }
  const stream = new ReadableStream<Uint8Array>({
    type: 'bytes',
    start(controller) {
      close = () => controller.close();
      if (signal.aborted) end();
      else signal.addEventListener('abort', end, { once: true });
    },
    cancel() {
      close = undefined;
      end();
    },
  });
  return { stream, [Symbol.dispose]: end };
}

/** Interrupt only this wait on disconnect. Release the reader whichever side wins. */
export function withCallerLifetime<A, E, R>(
  wait: Effect.Effect<A, E, R>,
  callerLifetime?: ReadableStream<Uint8Array>,
) {
  if (callerLifetime === undefined) return wait;
  return Effect.acquireUseRelease(
    Effect.sync(() => callerLifetime.getReader()),
    reader => {
      const disconnected = Effect.tryPromise(() => reader.read()).pipe(
        Effect.repeat({ until: read => read.done === true }),
        Effect.ignore,
        Effect.andThen(() =>
          Effect.fail(makeZerospinError('foreground-caller-disconnected')),
        ),
      );
      return Effect.raceFirst(disconnected, wait);
    },
    reader =>
      Effect.tryPromise(() => reader.cancel()).pipe(
        Effect.ignore,
        Effect.ensuring(Effect.sync(() => reader.releaseLock())),
      ),
  );
}
