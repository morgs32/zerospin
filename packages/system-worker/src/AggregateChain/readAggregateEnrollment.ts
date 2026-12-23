import type { IDb } from '@zerospin/core/drizzle/types';
import { ensureZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { enrollPinnedAggregatePredecessors } from './enrollAggregateRelease.js';

/** Cold pinned reads can request an omitted predecessor before this instance admits a command. */
export const readAggregateEnrollment = Effect.fn(
  'AggregateChain.readAggregateEnrollment',
)(function* (
  db: IDb,
  aggregateName: string,
  aggregateVersion: number,
  recoveryRegistry: IRecoveryRegistry,
) {
  const { replaySubscribers } = aggregateChainDbConfig.schema;
  const enrolled = () =>
    db
      .select()
      .from(replaySubscribers)
      .where(eq(replaySubscribers.aggregateVersion, aggregateVersion))
      .get();
  const current = enrolled();
  if (current !== undefined) return current;
  const spec = yield* getEmittingSystemSpec({
    aggregateName,
    aggregateVersion,
  }).pipe(
    Effect.catch(error =>
      error.code === 'system-spec-not-accepted'
        ? Effect.succeed(undefined)
        : Effect.fail(error),
    ),
  );
  if (!spec) return undefined;
  yield* Effect.try({
    try: () =>
      db.transaction(tx =>
        enrollPinnedAggregatePredecessors(
          tx,
          spec,
          aggregateName,
          aggregateVersion,
        ),
      ),
    catch: error =>
      ensureZerospinError({
        code: 'aggregate-replay-enrollment-failed',
        error,
      }),
  }).pipe(recoveryRegistry.commitWithRecovery);
  return enrolled();
});
