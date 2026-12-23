import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq, lte } from 'drizzle-orm';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

/**
 * AggregateChain can discard only input recoverable from a published AggregateVersionChain.
 * Pending deliveries and producer checkpoints have independent lifetimes.
 *
 * 1. Find the releases still owed replay.
 * 2. Separate replay coverage from publication.
 * 3. Advance the compaction boundary and delete its rows.
 */
export function compactAggregateHistory(
  tx: ITx,
  listedAggregateVersions: readonly number[],
) {
  const { commandProgress, commands, replaySubscribers } =
    aggregateChainDbConfig.schema;
  const progress = tx
    .select()
    .from(commandProgress)
    .where(eq(commandProgress.singleton, 1))
    .get();
  if (progress === undefined) {
    throw makeZerospinError('aggregate-command-progress-missing');
  }

  // 1 — Default every listed release to zero. A missing replay record
  // cannot prove that any finalized input is safe to drop.
  const replayThroughByVersion = new Map<number, number>(
    listedAggregateVersions.map(version => [version, 0]),
  );

  // 2 — A rebuild can obtain its initial prefix from its predecessor.
  // That allowance alone proves nothing was published by the rebuild.
  let publishedThroughIndex = 0;
  for (const subscriber of tx.select().from(replaySubscribers).all()) {
    if (subscriber.pendingBranchFloor !== null) {
      replayThroughByVersion.set(
        subscriber.aggregateVersion,
        subscriber.pendingBranchFloor,
      );
    } else if (replayThroughByVersion.has(subscriber.aggregateVersion)) {
      replayThroughByVersion.set(
        subscriber.aggregateVersion,
        Math.max(
          subscriber.initializationThroughIndex,
          subscriber.acknowledgedAggregateIndex,
        ),
      );
    }
    publishedThroughIndex = Math.max(
      publishedThroughIndex,
      subscriber.acknowledgedAggregateIndex,
    );
  }

  // 3 — Bound deletion by finalization, all owed releases and at least one
  // publication. Commit the boundary with deletion so reads can switch
  // to published history without a gap.
  let compactedThroughIndex = Math.min(
    progress.finalizedThroughIndex,
    publishedThroughIndex,
  );
  for (const replayThrough of replayThroughByVersion.values()) {
    compactedThroughIndex = Math.min(compactedThroughIndex, replayThrough);
  }
  if (compactedThroughIndex <= progress.compactedThroughIndex) return;
  tx.update(commandProgress)
    .set({ compactedThroughIndex })
    .where(eq(commandProgress.singleton, 1))
    .run();
  tx.delete(commands)
    .where(lte(commands.aggregateIndex, compactedThroughIndex))
    .run();
}
