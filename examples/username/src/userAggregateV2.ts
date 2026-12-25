import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { setAvatarV1 } from './setAvatarV1';
import { userActorV2 } from './userActorV2';
import { userAggregateV1 } from './userAggregateV1';

export const userAggregateV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: userAggregateV1,
  system: { setAvatar: setAvatarV1 },
  actors: { user: userActorV2 },
});
