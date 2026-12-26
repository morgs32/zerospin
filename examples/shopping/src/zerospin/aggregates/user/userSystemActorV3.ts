import * as sdk from '@zerospin/sdk/server';

import { addReleaseCartItemV2 } from './contracts/addReleaseCartItemV2';
import { userAggregateReleaseV2 } from './userAggregateReleaseV2';

export const userSystemActorV3 = sdk.upgradeActor({
  from: userAggregateReleaseV2.actors.system,
  version: 3,
  contracts: { addReleaseCartItem: addReleaseCartItemV2 },
});
