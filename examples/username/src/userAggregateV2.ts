import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { avatarId, avatarV1 } from './avatarV1';
import { userActorV2 } from './userActorV2';
import { userAggregateV1 } from './userAggregateV1';
import { userId } from './userId';
import { userSystemActorV2 } from './userSystemActorV2';
import { userV1 } from './userV1';

export const userAggregateV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: userAggregateV1,
  models: { avatar: avatarV1 },

  api: {
    userExists: {
      input: Schema.Struct({}),
      execute: (db: IContractReadDb<typeof userSystemActorV2.db.models>) =>
        db
          .findFirst(userV1, { where: { id: { eq: userId } } })
          .pipe(Effect.map(user => user !== undefined)),
    },
    currentAvatar: {
      input: Schema.Struct({}),
      execute: (db: IContractReadDb<typeof userSystemActorV2.db.models>) =>
        db
          .findFirst(avatarV1, { where: { id: { eq: avatarId } } })
          .pipe(Effect.map(avatar => avatar?.assetId ?? null)),
    },
  },
  actors: {
    system: userSystemActorV2,
    user: userActorV2,
  },
});
