import type { IDb } from '@zerospin/core/drizzle/types';
import { and, asc, isNull, lte } from 'drizzle-orm';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

/** Deliver originals to their addressed releases in aggregateIndex order. */
export function readDeliverableAggregateCommand(
  db: IDb,
  throughIndex?: number,
) {
  const { commands } = aggregateChainDbConfig.schema;
  return db
    .select()
    .from(commands)
    .where(
      and(
        isNull(commands.outcome),
        throughIndex === undefined
          ? undefined
          : lte(commands.aggregateIndex, throughIndex),
      ),
    )
    .orderBy(asc(commands.aggregateIndex))
    .limit(1)
    .get();
}
