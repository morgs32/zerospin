import { makeAggregate } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Use Team Chatroom's invitation and membership models. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
import { team } from '../../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryPublisherV1 } from './directoryPublisherV1.ts';

export const directoryTeamV2 = makeAggregate({
  definition: team,
  version: 2,
  actors: { directoryPublisher: directoryPublisherV1 },
  models: { membership: membershipV1, teamInvitation: teamInvitationV1 },
});
