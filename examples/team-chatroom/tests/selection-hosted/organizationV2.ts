import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { organization } from './organizationV1.ts';

export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
});
