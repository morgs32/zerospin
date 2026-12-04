import type { IAggregateSpec } from '@zerospin/core/aggregate/AggregateSpecSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { eq, isNotNull } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

export function pendingAggregateBranches(db: IDb) {
  const { replaySubscribers } = aggregateChainDbConfig.schema;
  return db
    .select({ aggregateVersion: replaySubscribers.aggregateVersion })
    .from(replaySubscribers)
    .where(isNotNull(replaySubscribers.pendingBranchFloor));
}

export function enrollAggregateRelease(
  tx: ITx,
  release: IAggregateSpec,
  progress: { admittedThroughIndex: number; compactedThroughIndex: number },
) {
  tx.insert(aggregateChainDbConfig.schema.replaySubscribers)
    .values({
      aggregateVersion: release.version,
      acknowledgedAggregateIndex: 0,
      branchFrom: release.branchFrom ?? null,
      rebuildFrom: release.rebuildFrom ?? null,
      initializationThroughIndex:
        release.rebuildFrom === undefined ? 0 : progress.admittedThroughIndex,
      pendingBranchFloor:
        release.branchFrom === undefined
          ? null
          : progress.compactedThroughIndex,
    })
    .onConflictDoNothing()
    .run();
}

/** An omitted release can first need its predecessor on a new Aggregate instance. */
export function enrollPinnedAggregatePredecessors(
  tx: ITx,
  spec: ISystemSpec,
  aggregateName: string,
  aggregateVersion: number,
) {
  const releases = spec.aggregates[aggregateName]?.releases;
  let release = releases?.[aggregateVersion];
  if (
    !release ||
    (release.branchFrom === undefined && release.rebuildFrom === undefined)
  ) {
    return;
  }
  const { commandProgress, replaySubscribers } = aggregateChainDbConfig.schema;
  const isEnrolled = (version: number) =>
    tx
      .select({ version: replaySubscribers.aggregateVersion })
      .from(replaySubscribers)
      .where(eq(replaySubscribers.aggregateVersion, version))
      .get() !== undefined;
  if (isEnrolled(aggregateVersion)) return;
  const progress = tx.select().from(commandProgress).get();
  if (!progress) throw makeZerospinError('aggregate-command-progress-missing');
  while (release) {
    enrollAggregateRelease(tx, release, progress);
    if (
      release.rebuildFrom !== undefined &&
      progress.admittedThroughIndex === 0
    ) {
      break;
    }
    const predecessor: number | undefined =
      release.branchFrom ?? release.rebuildFrom;
    if (predecessor === undefined || isEnrolled(predecessor)) break;
    release = releases?.[predecessor];
  }
}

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
  yield* recoveryRegistry.hold('initializeAggregateBranches');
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
  });
  // Recovery can finish an earlier branch while this enrollment awaits its alarm.
  if (pendingAggregateBranches(db).get()) {
    yield* recoveryRegistry.hold('initializeAggregateBranches');
  }
  return enrolled();
});
