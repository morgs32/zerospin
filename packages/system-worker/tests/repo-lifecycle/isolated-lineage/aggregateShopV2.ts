import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { aggregateShopV1 } from './aggregateShopV1.ts';

export const aggregateShopV2 = upgradeAggregate({
  branchFrom: aggregateShopV1,
  version: 2,
  contracts: { checkout: null },
});
