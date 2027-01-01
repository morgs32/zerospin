import { makeAggregate } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Use Team Chatroom's directory source models. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { directoryPublisherV1 } from '../selection/directoryPublisherV1.ts';
import { organizationAggregate } from '../selection/mutualDefinitions.ts';

export const directoryOrganizationV2 = makeAggregate({
  definition: organizationAggregate,
  version: 2,
  models: { membership: membershipV1, teamInvitation: teamInvitationV1 },
  actors: { directoryPublisher: directoryPublisherV1 },
});
