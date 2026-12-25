import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { listItemV1 } from './listItemV1';
import { listSystemActorV1 } from './listSystemActorV1.ts';

export const listAggregateV1 = makeAggregate({
  definition: defineAggregate({ name: 'list' }),
  version: 1,
  models: { listItem: listItemV1 },

  actors: {
    system: listSystemActorV1,
  },
});
