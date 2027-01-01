import { defineAggregateContract, makeContract } from '@zerospin/sdk';

import { confirmDrainDefinitionV1 } from './confirmDrainDefinitionV1.ts';

export const requestDrainV1 = makeContract({
  definition: defineAggregateContract('requestDrain'),
  version: 1,
  payload: {},
  models: {},
  operations: { confirm: confirmDrainDefinitionV1.externalOperation },
  program: ({ operations }) => operations.confirm({ payload: {} }),
});
