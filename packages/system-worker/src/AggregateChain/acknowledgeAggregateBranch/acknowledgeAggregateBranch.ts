import type { IDb } from '@zerospin/core/drizzle/types';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { AggregateChain } from '../AggregateChain.js';
import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { compactAggregateHistory } from '../compactAggregateHistory.js';
import { readAggregatePredecessor } from '../readAggregatePredecessor.js';
import { pendingAggregateBranch } from '../readDeliverableAggregateCommand.js';

export const acknowledgeAggregateBranch = Effect.fn(
  'AggregateChain.acknowledgeAggregateBranch',
)(function* (props: {
  db: IDb;
  aggregateVersion: number;
  caughtUpThrough: number;
  listedAggregateVersions: readonly number[];
  finalizeCommandOutbox: Pick<
    AggregateChain['finalizeCommandOutbox'],
    'producerLease' | 'wake'
  >;
}) {
  const point = yield* readAggregatePredecessor(props.db, props);
  if (
    point.subscriber.branchFrom === null ||
    props.caughtUpThrough !== point.aggregateIndex
  ) {
    return yield* makeZerospinError('aggregate-branch-checkpoint-mismatch');
  }
  yield* props.finalizeCommandOutbox.producerLease;
  yield* Effect.try({
    try: () =>
      props.db.transaction(tx => {
        const { replaySubscribers } = aggregateChainDbConfig.schema;
        tx.update(replaySubscribers)
          .set({
            acknowledgedAggregateIndex: point.aggregateIndex,
          })
          .where(
            and(
              eq(replaySubscribers.aggregateVersion, props.aggregateVersion),
              pendingAggregateBranch(),
            ),
          )
          .run();
        compactAggregateHistory(tx, props.listedAggregateVersions);
      }),
    catch: error =>
      ensureZerospinError({
        code: 'aggregate-branch-acknowledgement-failed',
        error,
      }),
  });
  yield* props.finalizeCommandOutbox.wake();
}, Effect.scoped);
