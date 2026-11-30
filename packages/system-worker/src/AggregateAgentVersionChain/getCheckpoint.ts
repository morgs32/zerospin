import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { eq } from 'drizzle-orm';

import { aggregateAgentVersionChainDbConfig } from './aggregateAgentVersionChainDbConfig.js';

/** Read the captured publication position exactly, even when newer output is retained. */
export const getCheckpoint = makeFn('AggregateAgentVersionChain.getCheckpoint')(
  function* (props: { db: IDb; aggregateIndex: number }) {
    const { aggregateIndex, db } = props;
    if (!Number.isSafeInteger(aggregateIndex) || aggregateIndex < 0) {
      return yield* makeZerospinError('projection-history-checkpoint-invalid');
    }
    const initial = db
      .select()
      .from(aggregateAgentVersionChainDbConfig.schema.initialCheckpoint)
      .get();
    if (initial?.caughtUpThrough === aggregateIndex) {
      return {
        aggregateIndex,
        dispositionChainHash: initial.dispositionChainHash,
      };
    }
    const table = aggregateAgentVersionChainDbConfig.schema.exposedCommands;
    const checkpoint = db
      .select({
        aggregateIndex: table.aggregateIndex,
        dispositionChainHash: table.dispositionChainHash,
      })
      .from(table)
      .where(eq(table.aggregateIndex, aggregateIndex))
      .get();
    if (checkpoint === undefined) {
      return yield* makeZerospinError('projection-history-checkpoint-missing');
    }
    return checkpoint;
  },
);
