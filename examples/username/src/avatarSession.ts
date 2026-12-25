import { makeAggregateSessionDefinition } from '@zerospin/browser';

import { avatarV1 } from './avatarV1';
import type { system } from './system';
import { updateUsernameV1 } from './updateUsernameV1';
import { userIdentity } from './userIdentity';
import { userV1 } from './userV1';

export const avatarSession = makeAggregateSessionDefinition<typeof system>()({
  identity: userIdentity,
  systemName: 'username',
  aggregateName: 'user',
  aggregateVersion: 2,
  actorName: 'user',
  actorVersion: 2,
  sessionName: 'avatar',
  models: { user: userV1, avatar: avatarV1 },
  contracts: { updateUsername: updateUsernameV1 },
});
