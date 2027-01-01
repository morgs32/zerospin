import type { IActorDelta } from '@zerospin/core/aggregateSession/types';
import type { ITx } from '@zerospin/core/drizzle/types';

import { serviceProjectionDbConfig } from './serviceProjectionDbConfig.js';

/** A changed key moves to the batch's final checkpoint, including selection exits. */
export function recordServiceSelectionChanges(
  tx: ITx,
  lastIndex: number,
  delta: IActorDelta,
) {
  const { resourceChangeIndex } = serviceProjectionDbConfig.schema;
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
