import { makeServiceSessionDefinition } from '@zerospin/browser';

import { messageV1 } from './messageV1.ts';
import { member, sendMessageV2 } from './sendMessageV2.ts';

export const inbox = {
  systemName: 'chat',
  serviceName: 'messages',
  serviceVersion: 1,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'inbox',
  identity: member,
  models: { message: messageV1 },
  contracts: { sendMessage: sendMessageV2 },
} as const;

export const inboxSession = makeServiceSessionDefinition(inbox);
