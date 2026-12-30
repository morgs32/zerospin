import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';

import { aggregateFinishV1 } from './aggregateFinishV1.ts';
import { orderDestination, orderV1 } from './orderV1.ts';

export const aggregateCheckoutV1 = makeContract({
  definition: defineAggregateContract('checkout'),
  version: 1,
  payload: {},
  operations: {
    submit: makeCommandOperation({
      destination: orderDestination,
      contract: orderV1,
      continuation: aggregateFinishV1,
    }),
  },
  program: ({ operations }) => operations.submit({ payload: {} }),
});
