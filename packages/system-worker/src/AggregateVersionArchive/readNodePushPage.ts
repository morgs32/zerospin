import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, asc, eq, gt, lte } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import { readLocalAggregateHistoryCommand } from '../AggregateVersionChain/aggregateHistoryStorage.js';

import { aggregateVersionArchiveDbConfig } from './aggregateVersionArchiveDbConfig.js';

export const maxNodePushPageRows = 64;

const Cursor = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const NodePushPageRequest = Schema.Struct({
  nodeId: Schema.NonEmptyString,
  afterPushIndex: Cursor,
  lastPushIndex: Cursor,
  through: Cursor,
});

/** Seek only this Node's published positions. Read one evaluation at a time to bound page memory. */
export function readNodePushPage(
  db: IDb<typeof aggregateVersionArchiveDbConfig>,
  request: typeof NodePushPageRequest.Type,
) {
  const { nodeId, afterPushIndex, lastPushIndex, through } = request;
  const { nodePushes } = aggregateVersionArchiveDbConfig.schema;
  const positions = db
    .select()
    .from(nodePushes)
    .where(
      and(
        eq(nodePushes.nodeId, nodeId),
        gt(nodePushes.pushIndex, afterPushIndex),
        lte(nodePushes.pushIndex, lastPushIndex),
      ),
    )
    .orderBy(asc(nodePushes.pushIndex))
    .limit(maxNodePushPageRows + 1)
    .all();
  const commands: IEvaluatedAggregateCommand[] = [];
  let bytes = 0;
  for (const position of positions) {
    if (position.pushIndex !== afterPushIndex + commands.length + 1) {
      throw makeZerospinError('aggregate-push-order-invalid');
    }
    if (position.aggregateIndex > through) return { commands, hasMore: false };
    // A push is indivisible. Return even an oversized first evaluation alone so the Node can advance.
    if (commands.length === maxNodePushPageRows || bytes >= 1024 * 1024) {
      return { commands, hasMore: true };
    }
    const command = readLocalAggregateHistoryCommand(
      aggregateVersionArchiveDbConfig,
      db,
      position.aggregateIndex,
    );
    if (
      !command ||
      command.origin !== 'session' ||
      command.nodeId !== nodeId ||
      command.pushIndex !== position.pushIndex
    ) {
      throw makeZerospinError('aggregate-history-missing');
    }
    bytes += new TextEncoder().encode(JSON.stringify(command)).byteLength;
    if (commands.length && bytes > 1024 * 1024) {
      return { commands, hasMore: true };
    }
    commands.push(command);
  }
  if (afterPushIndex + commands.length !== lastPushIndex) {
    throw makeZerospinError('aggregate-history-missing');
  }
  return { commands, hasMore: false };
}
