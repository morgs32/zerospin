import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { createUserV1 } from './createUserV1.ts';
import { userV1 } from './userV1.ts';

const db = makeQueryDbVersion({ models: { user: userV1 } });
export const usersSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { user: db.findMany(db.models.user) },
  contracts: { createUser: createUserV1 },
});
