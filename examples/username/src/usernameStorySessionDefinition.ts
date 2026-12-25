import { makeAggregateSessionDefinition } from '@zerospin/browser';
import type { ISystem } from '@zerospin/core/system/types';

import { createUserV1 } from './createUserV1';
import { updateUsernameV1 } from './updateUsernameV1';
import { userIdentity } from './userIdentity';
import { userV1 } from './userV1';

export const usernameStorySessionDefinition =
  makeAggregateSessionDefinition<ISystem>()({
    identity: userIdentity,
    systemName: 'standalone',
    aggregateName: 'user',
    aggregateVersion: 1,
    actorName: 'user',
    actorVersion: 1,
    sessionName: 'usernameStory',
    models: { user: userV1 },
    // Story setup stages createUser here. Hosted Sessions provision through userActorV1.session.initialize.
    contracts: { createUser: createUserV1, updateUsername: updateUsernameV1 },
  });
