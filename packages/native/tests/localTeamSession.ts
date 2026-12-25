import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';

import { addTeamMemberV1 } from '../../system-worker/tests/team-chatroom-identity/contracts/addTeamMemberV1.ts';
import { moderatorTeamSession } from '../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';

export const localTeamSession = makeAggregateSessionDefinition<ISystem>()({
  systemName: 'standalone',
  aggregateName: 'team',
  aggregateVersion: 2,
  actorName: 'moderator',
  actorVersion: 1,
  sessionName: 'localTeam',
  identity: moderatorTeamSession.identity,
  models: moderatorTeamSession.models,
  contracts: {
    sendMessage: moderatorTeamSession.contracts.sendMessage,
    addTeamMember: addTeamMemberV1,
  },
});
