import { makeAggregateSessionDefinition } from '@zerospin/browser';

import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { memberIdentity } from './memberIdentity.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { teamAdminV1 } from './models/teamAdminV1.ts';
import { teamDigestV1 } from './models/teamDigestV1.ts';
import type { system } from './system.ts';

export const teamSession = makeAggregateSessionDefinition<typeof system>()({
  identity: memberIdentity,
  systemName: 'team-chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  actorName: 'member',
  actorVersion: 2,
  sessionName: 'team',
  models: {
    membership: membershipV1,
    teamAdmin: teamAdminV1,
    teamDigest: teamDigestV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
  contracts: { sendMessage: sendMessageV2 },
});
