import type { IDb } from '@zerospin/core/drizzle/types';
import { eq } from 'drizzle-orm';

import { serviceVersionChainDbConfig } from './serviceVersionChainDbConfig.js';

/** Publish the inherited checkpoint and start the first local archive at the following command. */
export function adoptBranchCheckpoint(
  db: IDb<typeof serviceVersionChainDbConfig>,
  props: {
    predecessorVersion: number;
    caughtUpThrough: number;
    dispositionChainHash: string;
    commandId: string | null;
  },
) {
  const { schema } = serviceVersionChainDbConfig;
  const {
    predecessorVersion,
    caughtUpThrough,
    dispositionChainHash,
    commandId,
  } = props;
  db.transaction(tx => {
    tx.insert(schema.branchPoint)
      .values({
        singletonId: 1,
        predecessorVersion,
        caughtUpThrough,
        dispositionChainHash,
      })
      .run();
    tx.update(schema.historyHead)
      .set({
        serviceIndex: caughtUpThrough,
        commandId,
        dispositionChainHash,
      })
      .where(eq(schema.historyHead.singletonId, 1))
      .run();
    tx.update(schema.archiveFanoutSubscribers)
      .set({
        acknowledgedServiceIndex: caughtUpThrough,
      })
      .where(eq(schema.archiveFanoutSubscribers.singletonId, 1))
      .run();
    tx.insert(schema.archives)
      .values({ firstServiceIndex: caughtUpThrough + 1 })
      .onConflictDoNothing()
      .run();
  });
}
