import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';

import { directoryMembership } from './directoryMembershipModelV1.ts';
import { membership } from './membershipModelV1.ts';
import { organization } from './organizationModelV1.ts';

const db = makeQueryDbVersion({ models: { organization, membership } });

export const directoryPublisherV1 = makeActor({
  definition: defineAggregateActor({ name: 'directoryPublisher' }),
  version: 1,
  db,
  subscribable: true,
  exposedModels: { organization, membership: directoryMembership },
  selections: {
    organization: db.findMany(organization),
    membership: db.findMany(membership),
  },
});
