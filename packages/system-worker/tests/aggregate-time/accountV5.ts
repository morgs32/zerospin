import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV4 } from './accountV4.ts';

export const accountV5 = upgradeAggregate({
  version: 5,
  rebuildFrom: accountV4,
  extensions: { createCounter: null },
});
