import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { program, replayOperations } from './program.ts';

export const lineage = defineAggregateContract('lineage');
export const lineageV1 = makeContract({
  definition: lineage,
  version: 1,
  payload: {},
  operations: replayOperations,
  program: ({ operations }) =>
    program({ operations, name: 'lineage', observation: '1' }),
});
