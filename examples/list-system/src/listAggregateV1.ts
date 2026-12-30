import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { addListItemV1 } from './addListItemV1';
import { listItemV1 } from './listItemV1';

export const listAggregateV1 = makeAggregate({
  definition: defineAggregate({ name: 'list' }),
  version: 1,
  models: { listItem: listItemV1 },

  actors: {},
  contracts: { addListItem: addListItemV1 },
});
