import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { desc, eq } from 'drizzle-orm';

import { serviceVersionChainDbConfig } from './serviceVersionChainDbConfig.js';

export interface IServiceArchiveAppend {
  firstServiceIndex: number;
  commands: readonly IEvaluatedServiceCommand[];
}

const { historyHead, nodePushArchives } = serviceVersionChainDbConfig.schema;

/** Publish the Node directory and its head together after Archive acknowledgement. */
export const appendEvaluatedCommandsTx = makeTx(
  'ServiceVersionChain.appendEvaluatedCommandsTx',
)(function* (
  tx: ITx<typeof serviceVersionChainDbConfig>,
  props: {
    serviceVersion: number;
    appends: readonly IServiceArchiveAppend[];
    last: IEvaluatedServiceCommand;
  },
) {
  const { serviceVersion, appends, last } = props;
  for (const { firstServiceIndex, commands } of appends) {
    for (const command of commands) {
      if (
        command.origin !== 'session' ||
        command.serviceVersion !== serviceVersion
      ) {
        continue;
      }
      const { nodeId, pushIndex } = command;
      const previous = tx
        .select({ lastPushIndex: nodePushArchives.lastPushIndex })
        .from(nodePushArchives)
        .where(eq(nodePushArchives.nodeId, nodeId))
        .orderBy(desc(nodePushArchives.lastPushIndex))
        .limit(1)
        .get();
      if (pushIndex !== (previous?.lastPushIndex ?? 0) + 1) {
        return yield* makeZerospinError('service-push-order-invalid');
      }
      tx.insert(nodePushArchives)
        .values({
          nodeId,
          firstServiceIndex,
          firstPushIndex: pushIndex,
          lastPushIndex: pushIndex,
        })
        .onConflictDoUpdate({
          target: [nodePushArchives.nodeId, nodePushArchives.firstServiceIndex],
          set: { lastPushIndex: pushIndex },
        })
        .run();
    }
  }
  const published = tx
    .update(historyHead)
    .set({
      serviceIndex: last.serviceIndex,
      commandId: last.id,
      dispositionChainHash: last.dispositionChainHash,
    })
    .where(eq(historyHead.singletonId, 1))
    .returning({ serviceIndex: historyHead.serviceIndex })
    .get();
  if (!published) {
    return yield* makeZerospinError('service-version-history-head-missing');
  }
});
