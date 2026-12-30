import { makeAggregateSessionDefinition } from '@zerospin/browser';
import type { ISystem } from '@zerospin/core/system/types';

/* oxlint-disable eslint/no-restricted-imports -- Reuse the Organization Session's identity and message model. */
import { memberIdentity } from '../../src/zerospin/memberIdentity.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { pinnedProfileV1 } from './pinnedProfileV1.ts';
import { removeMessageV1 } from './removeMessageV1.ts';

export const pinnedMessageAddress = {
  aggregateName: 'organization',
  aggregateVersion: 1,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'organization',
} as const;

export const pinnedMessageSession = makeAggregateSessionDefinition<ISystem>()({
  ...pinnedMessageAddress,
  systemName: 'chatroom',
  identity: memberIdentity,
  models: { message: messageV1 },
  serviceModels: { profile: pinnedProfileV1 },
  contracts: { removeMessage: removeMessageV1 },
});
