import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { recordAggregateValueV3 } from './recordAggregateValueV3.ts';

export const accountV2 = makeAggregate({
  definition: { name: 'account' },
  actors: {},
  version: 2,
  contracts: { recordValue: recordAggregateValueV3 },
  models: {},
});
