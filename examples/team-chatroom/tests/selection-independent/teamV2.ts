import { makeAggregate } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Use the owning example declarations in the fixture. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
import { team } from '../../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { directoryPublisherV1 } from '../selection/directoryPublisherV1.ts';

import { addMembersV1 } from './addMembersV1.ts';

export const teamV2 = makeAggregate({
  definition: team,
  version: 2,
  models: { membership: membershipV1, teamInvitation: teamInvitationV1 },
  actors: { directoryPublisher: directoryPublisherV1 },
  contracts: { addMembers: addMembersV1 },
});
