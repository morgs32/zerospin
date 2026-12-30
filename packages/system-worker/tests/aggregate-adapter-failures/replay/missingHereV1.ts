import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { program, replayOperations } from './program.ts';

export const missingHereV1 = makeContract({
  definition: defineAggregateContract('missingHere'),
  version: 1,
  payload: {},
  operations: replayOperations,
  program: ({ operations }) =>
    program({ operations, name: 'missing-here', observation: 'handled' }),
});
