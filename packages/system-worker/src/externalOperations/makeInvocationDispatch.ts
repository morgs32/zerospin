import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq, gt, lte } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';

import type { aggregateChainDbConfig } from '../AggregateChain/aggregateChainDbConfig.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { serviceChainDbConfig } from '../ServiceChain/serviceChainDbConfig.js';

import type { IEnqueueAcknowledgement } from './invocationStorage.js';

type IChainDbConfig =
  | typeof serviceChainDbConfig
  | typeof aggregateChainDbConfig;
type IVersionColumn = AnySQLiteColumn<{ data: number; notNull: true }>;

export function makeInvocationDispatch<E, R>(props: {
  db: IDb<IChainDbConfig>;
  progress: IChainDbConfig['schema']['externalInvocationProgress'];
  outbox: IChainDbConfig['schema']['externalOperationOutbox'];
  progressVersion: IVersionColumn;
  outboxVersion: IVersionColumn;
  enqueue(
    version: number,
    row: unknown,
  ): Effect.Effect<IEnqueueAcknowledgement, E, R>;
  background(effect: Effect.Effect<void, unknown, R>): void;
  recoveryRegistry: IRecoveryRegistry;
}) {
  const {
    db,
    progress,
    outbox,
    progressVersion,
    outboxVersion,
    recoveryRegistry,
  } = props;
  const name = 'externalInvocationDispatch';
  const liveReleases = new Set<number>();
  const scheduling = Semaphore.makeUnsafe(1);
  const pending = () =>
    db
      .select({ version: progressVersion })
      .from(progress)
      .where(gt(progress.lastEnqueueIndex, progress.acknowledgedEnqueueIndex));

  const acknowledge = makeTx('Chain.acknowledgeInvocationEnqueue')(function* (
    tx: ITx<IChainDbConfig>,
    version: number,
    sent: number,
    covered: number,
  ) {
    const position = eq(progressVersion, version);
    const cursor = tx.select().from(progress).where(position).get();
    if (
      !cursor ||
      !Number.isSafeInteger(covered) ||
      covered < sent ||
      covered > cursor.lastEnqueueIndex
    )
      return yield* makeZerospinError(
        'external-invocation-enqueue-ack-invalid',
      );
    if (covered <= cursor.acknowledgedEnqueueIndex) return;
    tx.update(progress)
      .set({ acknowledgedEnqueueIndex: covered })
      .where(position)
      .run();
    // The callback may have committed while the enqueue reply was in flight.
    tx.delete(outbox)
      .where(
        and(
          eq(outboxVersion, version),
          lte(outbox.enqueueIndex, covered),
          eq(outbox.continuationAdmitted, true),
        ),
      )
      .run();
  });

  const deliver = Effect.fn('Chain.deliverInvocations')(function* (
    version: number,
  ) {
    while (true) {
      const cursor = db
        .select()
        .from(progress)
        .where(eq(progressVersion, version))
        .get();
      if (!cursor || cursor.acknowledgedEnqueueIndex >= cursor.lastEnqueueIndex)
        return;
      const next = cursor.acknowledgedEnqueueIndex + 1;
      const row = db
        .select()
        .from(outbox)
        .where(and(eq(outboxVersion, version), eq(outbox.enqueueIndex, next)))
        .get();
      if (!row)
        return yield* makeZerospinError(
          'external-invocation-assignment-missing',
        );
      const reply = yield* props.enqueue(version, row);
      yield* acknowledge(db, version, next, reply.acknowledgedEnqueueIndex);
    }
  });
  const releaseIfIdle = Effect.suspend(() =>
    pending().limit(1).get() ? Effect.void : recoveryRegistry.release(name),
  ).pipe(scheduling.withPermits(1));
  const wake = Effect.fn('Chain.wakeInvocationDispatch')(function* () {
    const releases = pending().all();
    if (!releases.length) return yield* recoveryRegistry.release(name);
    yield* recoveryRegistry.hold(name);
    for (const { version } of releases) {
      if (liveReleases.has(version)) continue;
      liveReleases.add(version);
      props.background(
        deliver(version).pipe(
          Effect.ensuring(Effect.sync(() => liveReleases.delete(version))),
          Effect.andThen(releaseIfIdle),
        ),
      );
    }
  }, scheduling.withPermits(1));
  recoveryRegistry.register(name, wake());
  return { wake };
}
