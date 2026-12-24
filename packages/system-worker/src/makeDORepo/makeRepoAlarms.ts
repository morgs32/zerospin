import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Semaphore from 'effect/Semaphore';

type IRepoAlarmSource<SERVICES> = {
  readonly readNextWakeAt: () => number | null;
  readonly background?: () => Iterable<() => void>;
  readonly agentWakes?: () => Iterable<Effect.Effect<void, unknown, SERVICES>>;
};

/** A Durable Object has one physical alarm for all attached recovery and Agent work. */
export function makeRepoAlarms<SERVICES>(
  storage: Pick<DurableObjectStorage, 'getAlarm' | 'setAlarm' | 'deleteAlarm'>,
  start: (operation: Effect.Effect<void, unknown, SERVICES>) => void,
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

  const schedule = Effect.fn('RepoAlarms.schedule')(function* (
    preserveEarlier: boolean,
    prior: number | null,
  ) {
    const keepDue = preserveEarlier && !running && retryAt <= Date.now();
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
      if (!preserveEarlier) yield* Effect.promise(() => storage.deleteAlarm());
      return;
    }
    if (preserveEarlier && prior !== null && (prior > now || keepDue)) {
      next = Math.min(prior, next);
    }
    if ((yield* Effect.promise(() => storage.getAlarm())) !== next) {
      yield* Effect.promise(() => storage.setAlarm(next));
    }
  });

  const reconcile = Effect.fn('RepoAlarms.reconcile')((
    props: { preserveEarlier: boolean } = { preserveEarlier: true },
  ) => {
    const { preserveEarlier } = props;
    return Effect.gen(function* () {
      const prior = yield* protect(!running && retryAt <= Date.now());
      yield* schedule(preserveEarlier, prior);
    }).pipe(
      Effect.tapCause(() =>
        Effect.sync(() => {
          retryAt = Date.now() + 1_000;
        }),
      ),
      scheduling.withPermits(1),
    );
  });

  // Producers arm and commit under the same permit used to retire an idle alarm.
  const commitWithRecovery = <A, E, R>(transaction: Effect.Effect<A, E, R>) =>
    Effect.promise(() => storage.setAlarm(Date.now())).pipe(
      Effect.andThen(transaction),
      scheduling.withPermits(1),
    );

  return {
    commitWithRecovery,
    start,
    attach(source: IRepoAlarmSource<SERVICES>): void {
      sources.push(source);
    },
    reconcile,
    /*
     * One alarm dispatches recovery drains and due Agent wakes. Scheduling shares a
     * permit with producers so an idle pass cannot clear a newly armed alarm.
     *
     * 1. Protect and sample attached sources.
     * 2. Launch independent work.
     * 3. Schedule the next pass.
     */
    run: Effect.fn('RepoAlarms.run')(
      function* () {
        // 1 — Recompute the deadline before releasing the permit. A producer
        // arriving later can now arm its own pass safely.
        const { ready, operations } = yield* Effect.gen(function* () {
          const prior = yield* protect(false);
          const ready = sources.flatMap(source => [
            ...(source.background?.() ?? []),
          ]);
          const operations = sources.flatMap(source => [
            ...(source.agentWakes?.() ?? []),
          ]);
          running = operations.length > 0;
          retryAt = 0;
          // Decide from the same local snapshot before a producer can arm a newer pass.
          yield* schedule(false, prior);
          return { ready, operations };
        }).pipe(scheduling.withPermits(1));

        // 2 — Background drains own their promises. Collect every wake's Exit so
        // one failing Agent does not prevent another from running.
        for (const launch of ready) launch();
        if (!operations.length) return;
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

        // 3 — Revisit deadlines after the wakes have committed. Arrange another
        // attempt before propagating a combined failure.
        running = false;
        retryAt = failure === undefined ? 0 : Date.now() + 1_000;
        yield* schedule(false, null).pipe(scheduling.withPermits(1));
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
