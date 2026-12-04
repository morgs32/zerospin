import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Semaphore from 'effect/Semaphore';

type IRepoAlarmSource<SERVICES> = {
  readonly readNextWakeAt: () => number | null;
  readonly operations: () => Iterable<Effect.Effect<void, unknown, SERVICES>>;
};

/** A Durable Object has one physical alarm for all attached recovery and Agent work. */
export function makeRepoAlarms<SERVICES>(
  storage: Pick<DurableObjectStorage, 'getAlarm' | 'setAlarm' | 'deleteAlarm'>,
) {
  const sources: IRepoAlarmSource<SERVICES>[] = [];
  const scheduling = Semaphore.makeUnsafe(1);
  const dispatch = Semaphore.makeUnsafe(1);
  let running = false;
  let retryAt = 0;

  // A due alarm awaiting delivery already protects the next recovery pass.
  const protect = Effect.fn('RepoAlarms.protect')(function* (keepDue: boolean) {
    const now = Date.now();
    const watchdog = now + 1_000;
    const prior = yield* Effect.promise(() => storage.getAlarm());
    if (prior === null || (prior <= now && !keepDue) || prior > watchdog) {
      yield* Effect.promise(() => storage.setAlarm(watchdog));
    }
    return prior;
  });

  const reconcile = Effect.fn('RepoAlarms.reconcile')(
    function* (preserveEarlier: boolean) {
      const keepDue = preserveEarlier && !running && retryAt <= Date.now();
      const prior = yield* protect(keepDue);
      const now = Date.now();
      const backoff = running ? now + 1_000 : retryAt;
      let next = backoff || Infinity;
      for (const source of sources) {
        const deadline = source.readNextWakeAt();
        if (deadline !== null) {
          next = Math.min(
            next,
            deadline <= now ? Math.max(now, backoff) : deadline,
          );
        }
      }
      if (next === Infinity) {
        yield* Effect.promise(() => storage.deleteAlarm());
        return;
      }
      if (preserveEarlier && prior !== null && (prior > now || keepDue)) {
        next = Math.min(prior, next);
      }
      if ((yield* Effect.promise(() => storage.getAlarm())) !== next) {
        yield* Effect.promise(() => storage.setAlarm(next));
      }
    },
    Effect.onExit(exit =>
      Effect.sync(() => {
        if (Exit.isFailure(exit)) retryAt = Date.now() + 1_000;
      }),
    ),
    scheduling.withPermits(1),
  );

  return {
    attach(source: IRepoAlarmSource<SERVICES>): void {
      sources.push(source);
    },
    reconcile,
    run: Effect.fn('RepoAlarms.run')(
      function* () {
        if (sources.length === 0) return;
        running = true;
        yield* protect(false).pipe(scheduling.withPermits(1));
        const operations = sources.flatMap(source => [...source.operations()]);
        const exits = yield* Effect.forEach(operations, Effect.exit, {
          concurrency: 'unbounded',
        });
        let failure: Cause.Cause<unknown> | undefined;
        for (const exit of exits) {
          if (Exit.isFailure(exit)) {
            failure =
              failure === undefined
                ? exit.cause
                : Cause.combine(failure, exit.cause);
          }
        }
        running = false;
        retryAt = failure === undefined ? 0 : Date.now() + 1_000;
        yield* reconcile(false);
        if (failure !== undefined) return yield* Effect.failCause(failure);
      },
      Effect.onExit(exit =>
        Effect.sync(() => {
          running = false;
          if (Exit.isFailure(exit)) retryAt = Date.now() + 1_000;
        }),
      ),
      dispatch.withPermits(1),
    ),
  };
}

export type IRepoAlarms<SERVICES> = ReturnType<typeof makeRepoAlarms<SERVICES>>;
