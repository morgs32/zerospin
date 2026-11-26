import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { avatarV1 } from './avatarV1';
import { createUserV1 } from './createUserV1';
import { setAvatarV1 } from './setAvatarV1';
import { updateUsernameV1 } from './updateUsernameV1';
import { userActorV2 } from './userActorV2';
import { userAggregate, userAggregateV1 } from './userAggregateV1';
import { userV1 } from './userV1';

export const userAggregateV2 = makeAggregateRelease(userAggregate, {
  version: 2,
  rebuildFrom: userAggregateV1,
  models: { user: userV1, avatar: avatarV1 },
  system: {
    setAvatar: setAvatarV1,
    createUser: createUserV1,
    updateUsername: updateUsernameV1,
  },
  actors: { user: userActorV2 },
});
