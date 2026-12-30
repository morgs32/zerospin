import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';

export const accountV3 = makeAggregate({
  definition: accountAggregate,
  version: 3,
  actors: { viewer: viewerV1 },
  models: {},

  external: {},
});
