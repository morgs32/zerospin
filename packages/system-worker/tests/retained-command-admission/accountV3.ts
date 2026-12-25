import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';

export const accountV3 = makeAggregate({
  definition: accountAggregate,
  version: 3,
  actors: {},
  models: {},
  system: {},
  external: {},
});
