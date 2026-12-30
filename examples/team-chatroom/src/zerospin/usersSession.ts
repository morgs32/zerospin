import { makeServiceSessionDefinition } from '@zerospin/browser';

import { refreshInvitationsV1 } from './contracts/refreshInvitationsV1.ts';
import { memberIdentity } from './memberIdentity.ts';
import { addressV1 } from './models/addressV1.ts';
import { emailCheckV1 } from './models/emailCheckV1.ts';
import { teamInvitationV1 } from './models/teamInvitationV1.ts';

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
    emailCheck: emailCheckV1,
  },
  aggregateModels: { teamInvitation: teamInvitationV1 },
  contracts: {
    refreshInvitations: refreshInvitationsV1,
  },
});
