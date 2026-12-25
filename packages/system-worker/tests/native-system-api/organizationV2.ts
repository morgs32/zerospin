import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { organizationV1 } from './organizationV1.ts';

export const organizationV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: organizationV1,
  api: { canAccessMailbox: null },
});
