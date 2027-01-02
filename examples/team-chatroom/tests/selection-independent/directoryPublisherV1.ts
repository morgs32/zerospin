import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';

import { exposedMembershipV1 } from './exposedMembershipV1.ts';
import { membershipV1 } from './membershipV1.ts';

const db = makeQueryDbVersion({ models: { membership: membershipV1 } });

export const directoryPublisherV1 = makeActor({
  definition: defineAggregateActor({ name: 'directoryPublisher' }),
  version: 1,
  db,
  subscribable: true,
  exposedModels: { membership: exposedMembershipV1 },
  selections: { membership: db.findMany(membershipV1) },
});
