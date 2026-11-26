import type { IDb } from '@zerospin/core/drizzle/types';
import { and, asc, isNotNull, isNull, lt, lte, notExists } from 'drizzle-orm';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

/** Fanout starts after the fixed prefix; only the branch import can acknowledge that prefix first. */
export function pendingAggregateBranch() {
  const { replaySubscribers } = aggregateChainDbConfig.schema;
  return and(
    isNotNull(replaySubscribers.branchFrom),
    lt(
      replaySubscribers.acknowledgedAggregateIndex,
      replaySubscribers.initializationThroughIndex,
    ),
  );
}

/** Deliver the first pending original when every earlier branch checkpoint is installed. */
export function readDeliverableAggregateCommand(
  db: IDb,
  throughIndex?: number,
) {
  const { commands, replaySubscribers } = aggregateChainDbConfig.schema;
  return db
    .select()
    .from(commands)
    .where(
      and(
        isNull(commands.outcome),
        // A single ordered original outbox controls every change that can
        // advance predecessor resources, including replay by other releases.
        notExists(
          db
            .select({ aggregateVersion: replaySubscribers.aggregateVersion })
            .from(replaySubscribers)
            .where(
              and(
                pendingAggregateBranch(),
                lt(
                  replaySubscribers.initializationThroughIndex,
                  commands.aggregateIndex,
                ),
              ),
            ),
        ),
        throughIndex === undefined
          ? undefined
          : lte(commands.aggregateIndex, throughIndex),
      ),
    )
    .orderBy(asc(commands.aggregateIndex))
    .limit(1)
    .get();
}
