import * as server from '@zerospin/sdk/server';

import { directoryPublisherV1 } from './directoryPublisherV1.ts';
import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';
import { organizationAggregate, usersService } from './mutualDefinitions.ts';
import { profile } from './profileV1.ts';

export const subscribedUsersV1 = server.makeService({
  definition: usersService,
  version: 1,
  models: { profile },
  actors: { memberProfilePublisher: memberProfilePublisherV1 },
  subscriptions: {
    directoryPublisher: {
      aggregate: organizationAggregate,
      version: 3,
      actor: directoryPublisherV1,
    },
  },
});
