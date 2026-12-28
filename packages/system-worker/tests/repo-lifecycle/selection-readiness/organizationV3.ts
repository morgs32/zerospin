import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { organizationV2 } from './organizationV2.ts';

export const organizationV3 = upgradeAggregate({
  branchFrom: organizationV2,
  version: 3,
});
