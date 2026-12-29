import * as server from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Compose a directory from Team Chatroom's source models. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directory as directoryV1 } from './directoryV1.ts';
import { memberProfiles as memberProfilesV1 } from './memberProfilesV1.ts';
import { organizationAggregate, usersService } from './mutualDefinitions.ts';

export const subscribedOrganizationV3 = server.makeAggregate({
  definition: organizationAggregate,
  version: 3,
  models: { membership: membershipV1, teamInvitation: teamInvitationV1 },
  actors: { directory: directoryV1 },
  subscriptions: {
    profiles: {
      service: usersService,
      version: 1,
      actor: memberProfilesV1,
    },
  },
});
