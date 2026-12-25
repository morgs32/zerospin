import { makeAggregateSessionDefinition } from '@zerospin/browser';
import type { ISystem } from '@zerospin/core/system/types';
import { makeIdentity } from '@zerospin/sdk/browser';

import { sendMessageV2 } from '../../system-worker/tests/team-chatroom-identity/contracts/sendMessageV2.ts';
import { chatIdentity } from '../../system-worker/tests/team-chatroom-identity/identities.ts';
import { membershipV1 } from '../../system-worker/tests/team-chatroom-identity/models/membershipV1.ts';
import { messageAttachmentV1 } from '../../system-worker/tests/team-chatroom-identity/models/messageAttachmentV1.ts';
import { messageV1 } from '../../system-worker/tests/team-chatroom-identity/models/messageV1.ts';

// The simulated Actor renames the identity field shared with sendMessage@2.
export const chatUserTeamSession = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ chatUserId: chatIdentity.userId }),
  systemName: 'team-chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  actorName: 'member',
  actorVersion: 2,
  sessionName: 'chatUserTeam',
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
  contracts: { sendMessage: sendMessageV2 },
});
