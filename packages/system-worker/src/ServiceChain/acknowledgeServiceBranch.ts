import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';

import { compactServiceHistory } from './compactServiceHistory.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Commit the inherited publication position and release its suffix reservation together. */
export function acknowledgeServiceBranch(
  tx: ITx,
  props: {
    serviceVersion: number;
    caughtUpThrough: number;
  },
) {
  const { serviceVersion, caughtUpThrough } = props;
  const { admissionPosition, replaySubscribers } = serviceChainDbConfig.schema;
  const versionMatches = eq(replaySubscribers.serviceVersion, serviceVersion);
  const subscriber = tx
    .select()
    .from(replaySubscribers)
    .where(versionMatches)
    .get();
  if (subscriber?.listed !== true) {
    throw makeZerospinError('service-replay-enrollment-missing');
  }
  if (subscriber.pendingBranchFloor === null) {
    if (subscriber.initializationThroughIndex !== caughtUpThrough) {
      throw makeZerospinError('service-branch-checkpoint-mismatch');
    }
    return;
  }
  const admittedThrough =
    tx.select().from(admissionPosition).get()?.lastIndex ?? 0;
  if (
    caughtUpThrough < subscriber.pendingBranchFloor ||
    caughtUpThrough > admittedThrough
  ) {
    throw makeZerospinError('service-branch-checkpoint-out-of-range');
  }
  tx.update(replaySubscribers)
    .set({
      pendingBranchFloor: null,
      initializationThroughIndex: caughtUpThrough,
      acknowledgedServiceIndex: Math.max(
        subscriber.acknowledgedServiceIndex,
        caughtUpThrough,
      ),
    })
    .where(versionMatches)
    .run();
  compactServiceHistory(tx);
}
