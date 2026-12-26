import * as sdk from '@zerospin/sdk/server';

import { userAggregateReleaseV2 } from './userAggregateReleaseV2';
import { userSystemActorV3 } from './userSystemActorV3';

export const userAggregateReleaseV3 = sdk.upgradeAggregate({
  rebuildFrom: userAggregateReleaseV2,
  version: 3,
  actors: {
    system: userSystemActorV3,
  },
});
