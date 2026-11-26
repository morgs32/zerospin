import type { ITx } from '@zerospin/core/drizzle/types';
import { eq, lte } from 'drizzle-orm';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Delete the finalized prefix covered by every owed release and one publication. */
export function compactServiceHistory(tx: ITx) {
  const { commands, finalizedPosition, replaySubscribers } =
    serviceChainDbConfig.schema;
  const progress = tx.select().from(finalizedPosition).get();
  if (progress === undefined) return;
  const listed = tx
    .select()
    .from(replaySubscribers)
    .where(eq(replaySubscribers.listed, true))
    .all();
  let coveredThrough = progress.lastIndex;
  let publishedThrough = 0;
  for (const subscriber of listed) {
    coveredThrough = Math.min(
      coveredThrough,
      subscriber.pendingBranchFloor ??
        Math.max(
          subscriber.initializationThroughIndex,
          subscriber.acknowledgedServiceIndex,
        ),
    );
    publishedThrough = Math.max(
      publishedThrough,
      subscriber.acknowledgedServiceIndex,
    );
  }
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
