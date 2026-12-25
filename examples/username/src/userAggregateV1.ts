import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { userActorV1 } from './userActorV1';
import { userSystemActorV1 } from './userSystemActorV1';
import { userV1 } from './userV1';

export const userAggregate = defineAggregate({ name: 'user' });

export const userAggregateV1 = makeAggregate({
  definition: userAggregate,
  version: 1,
  models: { user: userV1 },

  actors: {
    system: userSystemActorV1,
    user: userActorV1,
  },
});
