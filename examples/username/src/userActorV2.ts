import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { avatarId, avatarV1 } from './avatarV1';
import { userActorV1 } from './userActorV1';
import { userV1 } from './userV1';

const db = makeQueryDbVersion({ models: { user: userV1, avatar: avatarV1 } });

export const userActorV2 = upgradeActor({
  from: userActorV1,
  version: 2,
  db,
  session: { exposedModels: { avatar: avatarV1 } },
  selections: {
    avatar: db.findMany(avatarV1, { where: { id: { eq: avatarId } } }),
  },
});
