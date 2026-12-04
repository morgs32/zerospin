import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';

import { countReservationsDefinitionV1 } from './countReservationsDefinitionV1.ts';

export const requestCountV1 = makeAggregateContractRelease(
  defineAggregateContract('requestCount'),
  {
    version: 1,
    payload: {},
    operations: {
      countReservations: countReservationsDefinitionV1.externalOperation,
    },
    program: ({ operations }) => operations.countReservations({ payload: {} }),
  },
);
