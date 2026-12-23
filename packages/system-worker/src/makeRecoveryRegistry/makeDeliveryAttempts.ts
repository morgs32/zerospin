import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

/** Claim eligible work synchronously. Eviction forgets both live claims and cooldowns. */
export function makeDeliveryAttempts<K>() {
  const retryAt = new Map<K, number>();
  return <E, R>(key: K, delivery: Effect.Effect<void, E, R>) => {
    if ((retryAt.get(key) ?? 0) > Date.now()) return undefined;
    retryAt.set(key, Infinity);
    return delivery.pipe(
      Effect.onExit(exit =>
        Effect.sync(() => {
          if (Exit.isFailure(exit)) retryAt.set(key, Date.now() + 1_000);
          else retryAt.delete(key);
        }),
      ),
    );
  };
}
