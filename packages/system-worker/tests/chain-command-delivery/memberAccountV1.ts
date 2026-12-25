import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';

import { member } from './memberV1.ts';

export const memberAccountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  actors: { member },
});
