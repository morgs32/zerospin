import { makeService } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Use the owning example declaration in the fixture.
import { team } from '../../src/zerospin/team.ts';
import { directoryPublisherV1 } from '../selection/directoryPublisherV1.ts';
import { memberProfilePublisherV1 } from '../selection/memberProfilePublisherV1.ts';
import { users } from '../selection/profileServiceV1.ts';
import { profile } from '../selection/profileV1.ts';

import { saveProfilesV1 } from './saveProfilesV1.ts';

export const usersV1 = makeService({
  definition: users,
  version: 1,
  models: { profile },
  contracts: { saveProfiles: saveProfilesV1 },
  actors: { memberProfilePublisher: memberProfilePublisherV1 },
  subscriptions: {
    directoryPublisher: {
      aggregate: team,
      version: 2,
      actor: directoryPublisherV1,
    },
  },
});
