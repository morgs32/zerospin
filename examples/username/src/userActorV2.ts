import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { avatarV1, avatarId } from './avatarV1';
import { updateUsernameV1 } from './updateUsernameV1';
import { userActorV1 } from './userActorV1';
import { userId } from './userId';
import { userV1 } from './userV1';

const db = makeQueryDbVersion({ models: { user: userV1, avatar: avatarV1 } });

export const userActorV2 = makeAggregateActorRelease(
  defineAggregateActor({ name: 'user' }),
  {
    version: 2,
    db,
    exposedModels: { user: userV1, avatar: avatarV1 },
    identity: userActorV1.identity,
    authentication: userActorV1.authentication,
    authorize: userActorV1.authorize,
    contracts: { updateUsername: updateUsernameV1 },
    selections: {
      avatar: db.query.avatar.findMany({ where: { id: { eq: avatarId } } }),
      user: db.query.user.findMany({ where: { id: { eq: userId } } }),
    },
  },
);
