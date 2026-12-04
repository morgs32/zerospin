import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';

export const accountV3 = makeAggregateRelease(accountAggregate, {
  version: 3,
  actors: {},
  models: {},
  system: {},
  external: {},
});
