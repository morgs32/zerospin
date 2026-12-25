import * as sdk from '@zerospin/sdk';

import { userAggregateReleaseV1 } from './userAggregateReleaseV1';

export const userAggregateReleaseV2 = sdk.upgradeAggregate({
  branchFrom: userAggregateReleaseV1,
  version: 2,
  contracts: {
    createTrackingLabel: null,
    updateTrackingInfo: null,
  },
});
