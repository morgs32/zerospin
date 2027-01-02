import { makeAggregate } from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

import { exposed as profile } from '../selection/exposedProfileV1.ts';
import {
  organizationAggregate,
  usersService,
} from '../selection/mutualDefinitions.ts';

import { changeDirectoryV1 } from './changeDirectoryV1.ts';
import { directoryPublisherV1 } from './directoryPublisherV1.ts';
import { invitation } from './invitationModelV1.ts';
import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';
import { membership } from './membershipModelV1.ts';
import { organization } from './organizationModelV1.ts';

export const organizationV1 = makeAggregate({
  definition: organizationAggregate,
  version: 1,
  models: { organization, membership, invitation },
  contracts: { changeDirectory: changeDirectoryV1 },
  actors: { directoryPublisher: directoryPublisherV1 },
  api: {
    profiles: {
      input: Schema.Literal('all'),
      execute: db => db.findMany(profile, { orderBy: { id: 'asc' } }),
    },
  },
  subscriptions: {
    memberProfilePublisher: {
      service: usersService,
      version: 1,
      actor: memberProfilePublisherV1,
    },
  },
});
