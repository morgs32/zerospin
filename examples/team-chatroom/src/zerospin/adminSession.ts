import { makeAggregateSessionDefinition } from '@zerospin/browser';

import { inviteMemberV1 } from './contracts/inviteMemberV1.ts';
import { revokeInvitationV1 } from './contracts/revokeInvitationV1.ts';
import { memberIdentity } from './memberIdentity.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { teamAdminV1 } from './models/teamAdminV1.ts';
import { teamInvitationV1 } from './models/teamInvitationV1.ts';
import type { system } from './system.ts';

export const adminSession = makeAggregateSessionDefinition<typeof system>()({
  identity: memberIdentity,
  systemName: 'team-chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  actorName: 'admin',
  actorVersion: 1,
  sessionName: 'admin',
  models: {
    membership: membershipV1,
    teamAdmin: teamAdminV1,
    teamInvitation: teamInvitationV1,
  },
  contracts: {
    inviteMember: inviteMemberV1,
    revokeInvitation: revokeInvitationV1,
  },
});
