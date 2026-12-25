import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { aggregateRelease as gameReleaseV1 } from './gameAggregateReleaseV1';
import { humanV2 } from './humanActorV2';
import { savedPositionV1 } from './savedPositionV1';

export const gameReleaseV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: gameReleaseV1,
  models: { savedPosition: savedPositionV1 },
  actors: { human: humanV2 },
});
