import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { memberProfiles } from './memberProfilesV1.ts';
import { users } from './profileServiceV1.ts';

export const organization = server.makeAggregate({
  definition: sdk.defineAggregate({ name: 'organization' }),
  version: 1,
  actors: {},
  subscriptions: {
    members: { service: users, version: 1, actor: memberProfiles },
  },
});
