import * as server from '@zerospin/sdk/server';

import { directory as directoryV1 } from './directoryV1.ts';
import { memberProfiles as memberProfilesV1 } from './memberProfilesV1.ts';
import { organizationAggregate, usersService } from './mutualDefinitions.ts';
import { profile } from './profileV1.ts';

export const subscribedUsersV1 = server.makeService({
  definition: usersService,
  version: 1,
  models: { profile },
  actors: { memberProfiles: memberProfilesV1 },
  subscriptions: {
    organizations: {
      aggregate: organizationAggregate,
      version: 3,
      actor: directoryV1,
    },
  },
});
