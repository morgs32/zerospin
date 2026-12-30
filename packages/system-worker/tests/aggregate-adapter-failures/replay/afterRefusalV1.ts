import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { program, replayOperations } from './program.ts';

export const afterRefusalV1 = makeContract({
  definition: defineAggregateContract('afterRefusal'),
  version: 1,
  payload: {},
  operations: replayOperations,
  program: ({ operations }) =>
    program({ operations, name: 'after-refusal', observation: 'continued' }),
});
