import type { IDb } from '@zerospin/core/drizzle/types';
import { asc, gt } from 'drizzle-orm';

import { aggregateVersionChainDbConfig } from './aggregateVersionChainDbConfig.js';

/** The next physical Archive can belong to a different Node or Actor. */
export function readArchiveEnd(
  db: IDb<typeof aggregateVersionChainDbConfig>,
  firstAggregateIndex: number,
) {
  const { archives } = aggregateVersionChainDbConfig.schema;
  const next = db
    .select()
    .from(archives)
    .where(gt(archives.firstAggregateIndex, firstAggregateIndex))
    .orderBy(asc(archives.firstAggregateIndex))
    .limit(1)
    .get();
  return next === undefined
    ? Number.MAX_SAFE_INTEGER
    : next.firstAggregateIndex - 1;
}
