import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV1 } from './accountV1.ts';

export const accountV2 = upgradeAggregate({
  rebuildFrom: accountV1,
  version: 2,
  contracts: { reserveBatch: null },
});
