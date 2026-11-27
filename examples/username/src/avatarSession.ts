import { makeAggregateSessionDefinition } from '@zerospin/browser';
import * as Schema from 'effect/Schema';

import { avatarV1 } from './avatarV1';
import { updateUsernameV1 } from './updateUsernameV1';
import { userV1 } from './userV1';

export const avatarSession = makeAggregateSessionDefinition({
  systemName: 'username',
  aggregateName: 'user',
  aggregateVersion: 2,
  actorName: 'user',
  actorVersion: 2,
  sessionName: 'avatar',
  claimsSchema: Schema.Struct({
    userId: Schema.String,
    aggregateId: Schema.String,
  }),
  models: { user: userV1, avatar: avatarV1 },
  contracts: { updateUsername: updateUsernameV1 },
});
