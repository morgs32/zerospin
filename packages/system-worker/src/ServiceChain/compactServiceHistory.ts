import type { ITx } from '@zerospin/core/drizzle/types';
import { eq, isNotNull, lte, or } from 'drizzle-orm';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/**
 * ServiceChain can discard only input recoverable from a published ServiceVersionChain.
 * Pending deliveries and producer checkpoints have independent lifetimes.
 *
 * 1. Find the releases still owed replay.
 * 2. Separate replay coverage from publication.
 * 3. Advance the compaction boundary and delete its rows.
 */
export function compactServiceHistory(tx: ITx) {
  const { commands, finalizedPosition, replaySubscribers } =
    serviceChainDbConfig.schema;
  const progress = tx.select().from(finalizedPosition).get();
  if (progress === undefined) return;

  // 1 — An omitted branch still needs its suffix until import completes.
  // Its pending floor survives changes to ordinary membership.
  const subscribers = tx
    .select()
    .from(replaySubscribers)
    .where(
      or(
        eq(replaySubscribers.listed, true),
        isNotNull(replaySubscribers.pendingBranchFloor),
      ),
    )
    .all();

  // 2 — A rebuild can obtain its initial prefix from its predecessor.
  // That allowance alone proves nothing was published by the rebuild.
  let coveredThrough = progress.lastIndex;
  let publishedThrough = 0;
  for (const subscriber of subscribers) {
    coveredThrough = Math.min(
      coveredThrough,
      subscriber.pendingBranchFloor ??
        Math.max(
          subscriber.initializationThroughIndex,
          subscriber.acknowledgedServiceIndex,
        ),
    );
    if (subscriber.listed) {
      publishedThrough = Math.max(
        publishedThrough,
        subscriber.acknowledgedServiceIndex,
      );
    }
  }

  // 3 — Bound deletion by finalization, all owed releases and at least one
  // publication. Commit the boundary with deletion so reads can switch
  // to published history without a gap.
  const compactedThroughIndex = Math.min(coveredThrough, publishedThrough);
  if (compactedThroughIndex <= progress.compactedThroughIndex) return;
  tx.update(finalizedPosition)
    .set({ compactedThroughIndex })
    .where(eq(finalizedPosition.singleton, 1))
    .run();
  tx.delete(commands)
    .where(lte(commands.serviceIndex, compactedThroughIndex))
    .run();
}
