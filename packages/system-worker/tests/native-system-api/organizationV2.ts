import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { membershipV1 } from './membershipV1.ts';
import { organizationV1 } from './organizationV1.ts';

export const organizationV2 = makeAggregateRelease(organizationV1.definition, {
  version: 2,
  rebuildFrom: organizationV1,
  models: { membership: membershipV1 },
  actors: {},
  system: organizationV1.system,
});
