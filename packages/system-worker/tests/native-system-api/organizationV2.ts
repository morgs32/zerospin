import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { organizationV1 } from './organizationV1.ts';

export const organizationV2 = makeAggregateRelease(organizationV1.definition, {
  version: 2,
  rebuildFrom: organizationV1,
  models: organizationV1.models,
  actors: {},
  system: organizationV1.system,
});
