import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { countReservationsDefinitionV1 } from './countReservationsDefinitionV1.ts';

export const requestCountV1 = makeContract({
  definition: defineAggregateContract('requestCount'),
  version: 1,
  payload: {},
  operations: {
    countReservations: countReservationsDefinitionV1.externalOperation,
  },
  program: ({ operations }) => operations.countReservations({ payload: {} }),
});
