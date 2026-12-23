import { makeAggregateExposedCommand } from '@zerospin/core/aggregateSession/aggregateExposedCommandsTable';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, asc, desc, gt, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateAgentVersionChainDbConfig } from './aggregateAgentVersionChainDbConfig.js';

export function readAggregateAgentTip(db: IDb) {
  const { exposedCommands, initialCheckpoint } =
    aggregateAgentVersionChainDbConfig.schema;
  const latest = db
    .select({ index: exposedCommands.aggregateIndex })
    .from(exposedCommands)
    .orderBy(desc(exposedCommands.aggregateIndex))
    .get();
  return (
    latest?.index ??
    db.select().from(initialCheckpoint).get()?.caughtUpThrough ??
    0
  );
}

/** Only evaluated commands after the imported checkpoint produce selected changes. */
export const readAggregateAgentPage = Effect.fn(
  'AggregateAgentVersionChain.readPage',
)(function* (db: IDb, page: { afterIndex: number; maxIndex?: number }) {
  const { exposedCommands } = aggregateAgentVersionChainDbConfig.schema;
  const lastIndex = readAggregateAgentTip(db);
  const through = Math.min(page.maxIndex ?? lastIndex, lastIndex);
  const rows = db
    .select()
    .from(exposedCommands)
    .where(
      and(
        gt(exposedCommands.aggregateIndex, page.afterIndex),
        lte(exposedCommands.aggregateIndex, through),
      ),
    )
    .orderBy(asc(exposedCommands.aggregateIndex))
    .limit(64)
    .all();
  const commands = [];
  let bytes = 0;
  for (const row of rows) {
    if (row.aggregateIndex !== page.afterIndex + commands.length + 1) {
      return yield* makeZerospinError('agent-history-index-gap');
    }
    const command =
      yield* aggregateAgentVersionChainDbConfig.tables.exposedCommands.decodeRow(
        row,
      );
    const exposed = {
      ...makeAggregateExposedCommand({ ...command, failure: null }),
      ...(command.pushIndex === null ? {} : { pushIndex: command.pushIndex }),
    };
    const size = new TextEncoder().encode(JSON.stringify(exposed)).byteLength;
    if (commands.length && bytes + size > 1024 * 1024) break;
    bytes += size;
    commands.push({ index: row.aggregateIndex, row: exposed });
  }
  return { rows: commands, lastIndex };
});
