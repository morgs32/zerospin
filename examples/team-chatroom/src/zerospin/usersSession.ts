import { makeServiceSessionDefinition } from '@zerospin/browser';

import { refreshInvitationsV1 } from './contracts/refreshInvitationsV1.ts';
import { respondToInvitationV1 } from './contracts/respondToInvitationV1.ts';
import { memberIdentity } from './memberIdentity.ts';
import { addressV1 } from './models/addressV1.ts';
import { emailCheckV1 } from './models/emailCheckV1.ts';
import { invitationActionV1 } from './models/invitationActionV1.ts';
import { subscribedTeamInvitation } from './models/subscribedTeamInvitation.ts';

export const usersSession = makeServiceSessionDefinition({
  identity: memberIdentity,
  systemName: 'team-chatroom',
  serviceName: 'users',
  serviceVersion: 1,
  actorName: 'account',
  actorVersion: 1,
  sessionName: 'users',
  models: {
    address: addressV1,
    teamInvitations_teamInvitation: subscribedTeamInvitation,
    emailCheck: emailCheckV1,
    invitationAction: invitationActionV1,
  },
  contracts: {
    refreshInvitations: refreshInvitationsV1,
    respondToInvitation: respondToInvitationV1,
  },
});
