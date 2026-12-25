import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { avatarV1 } from './avatarV1';
import { setAvatarV1 } from './setAvatarV1';
import { userAggregateV1 } from './userAggregateV1';

const db = makeQueryDbVersion({
  models: { ...userAggregateV1.actors.system.db.models, avatar: avatarV1 },
});
export const userSystemActorV2 = upgradeActor({
  from: userAggregateV1.actors.system,
  version: 2,
  db,
  selections: { avatar: db.findMany(avatarV1) },
  contracts: { setAvatar: setAvatarV1 },
});
