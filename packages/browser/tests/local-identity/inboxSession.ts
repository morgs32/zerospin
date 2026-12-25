import { makeServiceSessionDefinition } from '@zerospin/browser';

import { member, sendMessageV2 } from './sendMessageV2.ts';

export const inbox = {
  systemName: 'chat',
  serviceName: 'messages',
  serviceVersion: 1,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'inbox',
  identity: member,
  models: {},
  contracts: { sendMessage: sendMessageV2 },
} as const;

export const inboxSession = makeServiceSessionDefinition(inbox);
