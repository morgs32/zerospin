import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV1 } from './accountV1.ts';
import { observeTimeV2 } from './observeTimeV2.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  branchFrom: accountV1,
  system: { observeTime: observeTimeV2, reserveBatch: null },
  contracts: { reserveBatch: null },
});
