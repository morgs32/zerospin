import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { recordAggregateValueV3 } from './recordAggregateValueV3.ts';

export const accountV2 = makeAggregate({
  definition: { name: 'account' },
  version: 2,
  actors: {},
  models: {},
  system: { recordValue: recordAggregateValueV3 },
});
