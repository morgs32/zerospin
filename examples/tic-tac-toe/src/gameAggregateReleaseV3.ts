import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { gameReleaseV2 } from './gameAggregateReleaseV2';
import { humanV3 } from './humanActorV3';
import { savedPositionV2 } from './savedPositionV2';

export const gameReleaseV3 = upgradeAggregate({
  version: 3,
  rebuildFrom: gameReleaseV2,
  models: { savedPosition: savedPositionV2 },
  actors: { human: humanV3 },
});
