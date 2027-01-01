import * as sdk from '@zerospin/sdk';

import {
  addReleaseCartItemV1,
  recordReleaseCartItem,
} from './addReleaseCartItemV1';

export const addReleaseCartItemV2 = sdk.upgradeContract({
  from: addReleaseCartItemV1,
  version: 2,
  down: ({ payload }) => payload,
  program: input => recordReleaseCartItem(input, 2),
});
