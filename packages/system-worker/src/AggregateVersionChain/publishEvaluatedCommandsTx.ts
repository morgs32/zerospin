import { type IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import { aggregateVersionChainDbConfig } from './aggregateVersionChainDbConfig.js';
import { originalSessionPush } from './evaluatedAggregateCommand.js';

export interface IArchiveAppend {
  firstAggregateIndex: number;
  commands: readonly IEvaluatedAggregateCommand[];
}

/** Only acknowledged ranges become readable. A directory without its head could expose an incomplete page. */
export const publishEvaluatedCommandsTx = makeTx(
  'AggregateVersionChain.publishEvaluatedCommandsTx',
)(function* (
  tx: ITx<typeof aggregateVersionChainDbConfig>,
  props: {
    aggregateVersion: number;
    appends: readonly IArchiveAppend[];
    last: IEvaluatedAggregateCommand;
  },
) {
  const { appends, aggregateVersion, last } = props;
  const { historyHead, nodePushArchives } =
    aggregateVersionChainDbConfig.schema;
  const encodeRange = Schema.encodeSync(
    aggregateVersionChainDbConfig.tables.nodePushArchives.codec,
  );
  for (const { firstAggregateIndex, commands } of appends) {
    for (const command of commands) {
      const push = originalSessionPush(command, aggregateVersion);
      if (!push) continue;
      const { nodeId, pushIndex } = push;
      tx.insert(nodePushArchives)
        .values(
          encodeRange({
            nodeId,
            firstAggregateIndex,
            firstPushIndex: pushIndex,
            lastPushIndex: pushIndex,
          }),
        )
        .onConflictDoUpdate({
          target: [
            nodePushArchives.nodeId,
            nodePushArchives.firstAggregateIndex,
          ],
          set: { lastPushIndex: pushIndex },
        })
        .run();
    }
  }
  const published = tx
    .update(historyHead)
    .set({
      aggregateIndex: last.aggregateIndex,
      commandId: last.id,
      dispositionChainHash: last.dispositionChainHash,
    })
    .where(eq(historyHead.singletonId, 1))
    .returning({ aggregateIndex: historyHead.aggregateIndex })
    .get();
  if (!published) return yield* makeZerospinError('aggregate-history-missing');
});
