import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';

import { viewerV1 as viewer } from '../../declarations/aggregateActors/viewerV1.ts';

import { afterRefusalV1 } from './afterRefusalV1.ts';

export const viewerV1 = makeActor({
  definition: defineAggregateActor({ name: 'viewer' }),
  version: 1,
  db: viewer.db,
  authentication: viewer.authentication,
  exposedModels: {},
  session: {},
  selections: {},
  contracts: { afterRefusal: afterRefusalV1 },
});
