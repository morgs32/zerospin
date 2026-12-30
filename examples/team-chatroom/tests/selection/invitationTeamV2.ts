import { makeAggregate } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Isolate the invitation publisher from Team's other Actor grants. */
import { invitationPublisherV1 } from '../../src/zerospin/actors/invitationPublisherV1.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
import { team } from '../../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

export const invitationTeamV2 = makeAggregate({
  definition: team,
  version: 2,
  models: { teamInvitation: teamInvitationV1 },
  actors: { invitationPublisher: invitationPublisherV1 },
});
