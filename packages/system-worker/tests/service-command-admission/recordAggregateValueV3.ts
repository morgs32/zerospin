import { upgradeAggregateContractRelease } from '@zerospin/core/contracts/make/upgradeAggregateContractRelease';

import { recordAggregateValueV2 } from './recordAggregateValueV2.ts';

export const recordAggregateValueV3 = upgradeAggregateContractRelease(
  recordAggregateValueV2,
  {
    version: 3,
  },
);
