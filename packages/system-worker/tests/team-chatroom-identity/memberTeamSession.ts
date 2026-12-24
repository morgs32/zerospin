import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';

import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import type { system } from './system.ts';

const defineSession = makeAggregateSessionDefinition<typeof system>();

export const memberTeamSession = defineSession({
  systemName: 'team-chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  actorName: 'member',
  actorVersion: 2,
  sessionName: 'memberTeam',
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
  contracts: { sendMessage: sendMessageV2 },
});
