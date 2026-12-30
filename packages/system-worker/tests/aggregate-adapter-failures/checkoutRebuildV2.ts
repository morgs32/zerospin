import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { stableOlderRelease } from './checkoutV1.ts';
import { checkoutV2Changes } from './checkoutV2.ts';

export const pinnedRebuildRelease = upgradeAggregate({
  ...checkoutV2Changes,
  rebuildFrom: stableOlderRelease,
});
