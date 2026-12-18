import type { IDb } from '@zerospin/core/drizzle/types';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { AggregateChain } from '../AggregateChain.js';
import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { compactAggregateHistory } from '../compactAggregateHistory.js';

export const acknowledgeAggregateBranch = Effect.fn(
  'AggregateChain.acknowledgeAggregateBranch',
)(function* (props: {
  db: IDb;
  aggregateVersion: number;
  caughtUpThrough: number;
  listedAggregateVersions: () => readonly number[];
  replayCommandsFanout: Pick<
    AggregateChain['replayCommandsFanout'],
    'producerLease' | 'wake'
  >;
}) {
  const {
    db,
    aggregateVersion,
    caughtUpThrough,
    listedAggregateVersions,
    replayCommandsFanout,
  } = props;
  yield* replayCommandsFanout.producerLease;
  yield* Effect.try({
    try: () =>
      db.transaction(tx => {
        const { commandProgress, replaySubscribers } =
          aggregateChainDbConfig.schema;
        const versionMatches = eq(
          replaySubscribers.aggregateVersion,
          aggregateVersion,
        );
        const subscriber = tx
          .select()
          .from(replaySubscribers)
          .where(versionMatches)
          .get();
        if (!subscriber || subscriber.branchFrom === null) {
          throw makeZerospinError('aggregate-branch-predecessor-invalid');
        }
        if (subscriber.pendingBranchFloor === null) {
          if (caughtUpThrough !== subscriber.initializationThroughIndex) {
            throw makeZerospinError('aggregate-branch-checkpoint-mismatch');
          }
          return;
        }
        const progress = tx.select().from(commandProgress).get();
        if (progress === undefined) {
          throw makeZerospinError('aggregate-command-progress-missing');
        }
        if (
          caughtUpThrough < subscriber.pendingBranchFloor ||
          caughtUpThrough > progress.admittedThroughIndex
        ) {
          throw makeZerospinError('aggregate-branch-checkpoint-out-of-range');
        }
        tx.update(replaySubscribers)
          .set({
            pendingBranchFloor: null,
            initializationThroughIndex: caughtUpThrough,
            acknowledgedAggregateIndex: caughtUpThrough,
          })
          .where(versionMatches)
          .run();
        compactAggregateHistory(tx, listedAggregateVersions());
      }),
    catch: error =>
      ensureZerospinError({
        code: 'aggregate-branch-acknowledgement-failed',
        error,
      }),
  });
  yield* replayCommandsFanout.wake();
}, Effect.scoped);
