import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { createUserV1 } from './createUserV1';
import { updateUsernameV1 } from './updateUsernameV1';
import { userV1 } from './userV1';

const db = makeQueryDbVersion({ models: { user: userV1 } });
export const userSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: { user: db.findMany(db.models.user) },
  contracts: { createUser: createUserV1, updateUsername: updateUsernameV1 },
});
