import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: {},
  actors: { viewer: viewerV1 },
  system: {},
  external: {},
});
