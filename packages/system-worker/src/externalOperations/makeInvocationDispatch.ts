import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq, gt, lte } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';

import type { aggregateChainDbConfig } from '../AggregateChain/aggregateChainDbConfig.js';
import { makeDeliveryAttempts } from '../makeRecoveryRegistry/makeDeliveryAttempts.js';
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
}) {
  const {
    db,
    progress,
    outbox,
    progressVersion,
    outboxVersion,
    background,
    enqueue,
  } = props;
  const attempt = makeDeliveryAttempts<number>();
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
    ) {
      return yield* makeZerospinError(
        'external-invocation-enqueue-ack-invalid',
      );
    }
    if (covered <= cursor.acknowledgedEnqueueIndex) return;
    tx.update(progress)
      .set({ acknowledgedEnqueueIndex: covered })
      .where(position)
      .run();
    // Release the complete dispatch once the pinned VersionRepo has committed it.
    tx.delete(outbox)
      .where(and(eq(outboxVersion, version), lte(outbox.enqueueIndex, covered)))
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
      if (
        !cursor ||
        cursor.acknowledgedEnqueueIndex >= cursor.lastEnqueueIndex
      ) {
        return;
      }
      const next = cursor.acknowledgedEnqueueIndex + 1;
      const row = db
        .select()
        .from(outbox)
        .where(and(eq(outboxVersion, version), eq(outbox.enqueueIndex, next)))
        .get();
      if (!row) {
        return yield* makeZerospinError(
          'external-invocation-assignment-missing',
        );
      }
      const reply = yield* enqueue(version, row);
      yield* acknowledge(db, version, next, reply.acknowledgedEnqueueIndex);
    }
  });

  return {
    pending: () => pending().limit(1).get() !== undefined,
    deliver: Effect.sync(() => {
      for (const { version } of pending().all()) {
        const delivery = attempt(version, deliver(version));
        if (delivery) background(delivery);
      }
    }),
  };
}
