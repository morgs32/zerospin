import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { program } from './program.ts';

export const missingHereV1 = makeContract({
  definition: defineAggregateContract('missingHere'),
  version: 1,
  payload: {},
  program,
});
