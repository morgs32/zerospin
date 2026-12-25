import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV3 } from './accountV3.ts';

export const accountV4 = upgradeAggregate({
  version: 4,
  rebuildFrom: accountV3,
});
