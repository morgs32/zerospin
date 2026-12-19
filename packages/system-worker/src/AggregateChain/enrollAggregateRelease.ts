import type { IAggregateSpec } from '@zerospin/core/aggregate/AggregateSpecSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { eq, isNotNull } from 'drizzle-orm';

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
