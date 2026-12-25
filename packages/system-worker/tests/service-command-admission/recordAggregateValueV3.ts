import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';

import { recordAggregateValueV2 } from './recordAggregateValueV2.ts';

export const recordAggregateValueV3 = upgradeContract({
  from: recordAggregateValueV2,
  version: 3,
});
