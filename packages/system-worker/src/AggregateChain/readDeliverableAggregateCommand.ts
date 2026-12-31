import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

/** The Chain cursor orders delivery independently of a command's outcome. */
export function readDeliverableAggregateCommand(
  db: IDb,
  throughIndex?: number,
) {
  const { commands, commandProgress } = aggregateChainDbConfig.schema;
  const progress = db
    .select()
    .from(commandProgress)
    .where(eq(commandProgress.singleton, 1))
    .get();
  if (progress === undefined) return;
  const next = progress.finalizedThroughIndex + 1;
  if (
    next > Math.min(progress.admittedThroughIndex, throughIndex ?? Infinity)
  ) {
    return;
  }
  const row = db
    .select()
    .from(commands)
    .where(eq(commands.aggregateIndex, next))
    .get();
  if (!row) throw makeZerospinError('aggregate-admitted-command-missing');
  return row;
}
