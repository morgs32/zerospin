import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { createUserV1 } from './createUserV1';
import { updateUsernameV1 } from './updateUsernameV1';
import { userActorV1 } from './userActorV1';
import { userV1 } from './userV1';

export const userAggregate = defineAggregate({ name: 'user' });

export const userAggregateV1 = makeAggregate({
  definition: userAggregate,
  version: 1,
  models: { user: userV1 },

  contracts: { createUser: createUserV1, updateUsername: updateUsernameV1 },
  actors: {
    user: userActorV1,
  },
});
