import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { aggregateCheckoutV1 } from './aggregateCheckoutV1.ts';

export const aggregateShopV1 = makeAggregate({
  definition: defineAggregate({ name: 'shop' }),
  version: 1,
  models: {},
  actors: {},
  contracts: { checkout: aggregateCheckoutV1 },
});
