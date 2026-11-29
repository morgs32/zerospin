import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { agentNodeRepoDbConfig } from '@zerospin/system-worker/agentNodeRepo/agentNodeRepoDbConfig';

/** Allocate the next position in the current Agent installation with its pending command. */
export function allocateAgentPushIndex(tx: ITx) {
  const { producerPosition } = agentNodeRepoDbConfig.schema;
  const pushIndex =
    (tx.select().from(producerPosition).get()?.lastPushIndex ?? 0) + 1;
  if (!Number.isSafeInteger(pushIndex)) {
    throw makeZerospinError('agent-push-index-exhausted');
  }
  tx.insert(producerPosition)
    .values({ singletonId: 1, lastPushIndex: pushIndex })
    .onConflictDoUpdate({
      target: producerPosition.singletonId,
      set: { lastPushIndex: pushIndex },
    })
    .run();
  return pushIndex;
}
