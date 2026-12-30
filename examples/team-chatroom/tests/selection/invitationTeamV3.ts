import { upgradeAggregate } from '@zerospin/sdk/server';

import { invitationTeamV2 } from './invitationTeamV2.ts';
import { revisedInvitationPublisherV2 } from './revisedInvitationPublisherV2.ts';
import { teamInvitationV2 } from './teamInvitationV2.ts';

export const invitationTeamV3 = upgradeAggregate({
  rebuildFrom: invitationTeamV2,
  version: 3,
  models: { teamInvitation: teamInvitationV2 },
  actors: { invitationPublisher: revisedInvitationPublisherV2 },
});
