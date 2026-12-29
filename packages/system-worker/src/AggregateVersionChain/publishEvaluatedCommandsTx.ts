import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';

import { aggregateSubmission } from '../AggregateVersionArchive/aggregateSubmission.js';

import { aggregateVersionChainDbConfig } from './aggregateVersionChainDbConfig.js';
import type { IEvaluatedAggregateCommand } from './evaluatedAggregateCommand.js';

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
  const { historyHead, nodePushArchives, actorSubmissionArchives } =
    aggregateVersionChainDbConfig.schema;
  for (const { firstAggregateIndex, commands } of appends) {
    for (const command of commands) {
      const submission = aggregateSubmission(command, aggregateVersion);
      if (!submission) continue;
      const { actorName, identityKey, push } = submission;
      tx.insert(actorSubmissionArchives)
        .values({ actorName, identityKey, firstAggregateIndex })
        .onConflictDoNothing()
        .run();
      if (!push) continue;
      const { nodeId, pushIndex } = push;
      tx.insert(nodePushArchives)
        .values({
          nodeId,
          firstAggregateIndex,
          firstPushIndex: pushIndex,
          lastPushIndex: pushIndex,
        })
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
