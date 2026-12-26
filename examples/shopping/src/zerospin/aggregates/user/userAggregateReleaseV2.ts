import * as sdk from '@zerospin/sdk/server';

import { userAggregateReleaseV1 } from './userAggregateReleaseV1';

export const userAggregateReleaseV2 = sdk.upgradeAggregate({
  branchFrom: userAggregateReleaseV1,
  version: 2,
  contracts: {
    createTrackingLabel: null,
    updateTrackingInfo: null,
  },
});
