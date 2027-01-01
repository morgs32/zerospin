import { makeService } from '@zerospin/sdk/server';

import { directoryPublisherV1 } from '../selection/directoryPublisherV1.ts';
import { memberProfilePublisherV1 } from '../selection/memberProfilePublisherV1.ts';
import {
  organizationAggregate,
  usersService,
} from '../selection/mutualDefinitions.ts';
import { profile } from '../selection/profileV1.ts';

export const versionPinnedUsersV1 = makeService({
  definition: usersService,
  version: 1,
  models: { profile },
  actors: { memberProfilePublisher: memberProfilePublisherV1 },
  subscriptions: {
    directoryPublisher: {
      aggregate: organizationAggregate,
      version: 2,
      actor: directoryPublisherV1,
    },
  },
});
