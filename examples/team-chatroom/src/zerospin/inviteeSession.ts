import { makeAggregateSessionDefinition } from '@zerospin/browser';

import { acceptInvitationV1 } from './contracts/acceptInvitationV1.ts';
import { declineInvitationV1 } from './contracts/declineInvitationV1.ts';
import { memberIdentity } from './memberIdentity.ts';
import type { system } from './system.ts';

export const inviteeSession = makeAggregateSessionDefinition<typeof system>()({
  identity: memberIdentity,
  systemName: 'team-chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  actorName: 'invitee',
  actorVersion: 1,
  sessionName: 'invitee',
  models: {},
  contracts: {
    acceptInvitation: acceptInvitationV1,
    declineInvitation: declineInvitationV1,
  },
});
