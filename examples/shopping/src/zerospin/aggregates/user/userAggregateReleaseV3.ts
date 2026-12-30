import * as sdk from '@zerospin/sdk/server';

import { addReleaseCartItemV2 } from './contracts/addReleaseCartItemV2';
import { userAggregateReleaseV2 } from './userAggregateReleaseV2';

export const userAggregateReleaseV3 = sdk.upgradeAggregate({
  rebuildFrom: userAggregateReleaseV2,
  version: 3,
  contracts: { addReleaseCartItem: addReleaseCartItemV2 },
});
