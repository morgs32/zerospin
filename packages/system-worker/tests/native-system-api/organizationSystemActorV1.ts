import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { membershipV1 } from './membershipV1.ts';
import { setAccessV1 } from './setAccessV1.ts';

const db = makeQueryDbVersion({ models: { membership: membershipV1 } });
export const organizationSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: { membership: db.findMany(db.models.membership) },
  contracts: { setAccess: setAccessV1 },
});
