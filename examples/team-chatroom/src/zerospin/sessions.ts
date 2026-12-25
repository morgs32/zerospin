import { makeAggregateSessionDefinition } from '@zerospin/browser';

import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { memberIdentity } from './memberIdentity.ts';
import { assetV1 } from './models/assetV1.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import type { system } from './system.ts';

const defineSession = makeAggregateSessionDefinition<typeof system>();
export const teamSession = defineSession({
  identity: memberIdentity,
  systemName: 'team-chatroom',
  aggregateName: 'team',
  aggregateVersion: 1,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'team',
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
  contracts: { sendMessage: sendMessageV2 },
});
export const librarySession = defineSession({
  identity: memberIdentity,
  systemName: 'team-chatroom',
  aggregateName: 'user',
  aggregateVersion: 1,
  actorName: 'owner',
  actorVersion: 1,
  sessionName: 'library',
  models: { asset: assetV1 },
  contracts: {},
});
