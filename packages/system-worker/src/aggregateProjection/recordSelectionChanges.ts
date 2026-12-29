import type { IActorDelta } from '@zerospin/core/aggregateSession/types';
import type { ITx } from '@zerospin/core/drizzle/types';

import { aggregateProjectionDbConfig } from './aggregateProjectionDbConfig.js';

/** The Actor indexes selection changes, including exits caused by unrelated writes. */
export function recordSelectionChanges(
  tx: ITx,
  lastIndex: number,
  delta: IActorDelta,
) {
  const { resourceChangeIndex } = aggregateProjectionDbConfig.schema;
  for (const [resources, deleted] of [
    [delta.upserted, false],
    [delta.deleted, true],
  ] as const) {
    for (const { modelName, id } of resources) {
      tx.insert(resourceChangeIndex)
        .values({ modelName, resourceId: id, lastIndex, deleted })
        .onConflictDoUpdate({
          target: [
            resourceChangeIndex.modelName,
            resourceChangeIndex.resourceId,
          ],
          set: { lastIndex, deleted },
        })
        .run();
    }
  }
}
