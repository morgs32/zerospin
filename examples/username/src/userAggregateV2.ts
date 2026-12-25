import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { userActorV2 } from './userActorV2';
import { userAggregateV1 } from './userAggregateV1';
import { userSystemActorV2 } from './userSystemActorV2';

export const userAggregateV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: userAggregateV1,

  actors: {
    system: userSystemActorV2,
    user: userActorV2,
  },
});
