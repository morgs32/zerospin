import { makeAggregateSessionDefinition } from '@zerospin/browser';

/* oxlint-disable eslint/no-restricted-imports -- Use the same browser declarations as Team Chatroom. */
import { memberIdentity } from '../../src/zerospin/memberIdentity.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */
import type { profileSystem } from '../selectionFixtures.ts';

import { exposed as profile } from './exposedProfileV1.ts';
import { sendMessageV1 } from './sendMessageV1.ts';

export const organizationSession = makeAggregateSessionDefinition<
  typeof profileSystem
>()({
  identity: memberIdentity,
  systemName: 'chatroom',
  aggregateName: 'organization',
  aggregateVersion: 1,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'organization',
  models: { message: messageV1 },
  serviceModels: { profile },
  contracts: { sendMessage: sendMessageV1 },
});
