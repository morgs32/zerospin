import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { program } from './program.ts';

export const lineage = defineAggregateContract('lineage');
export const lineageV1 = makeContract({
  definition: lineage,
  version: 1,
  payload: {},
  program,
});
