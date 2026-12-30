import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { viewerV1 as viewer } from '../../declarations/aggregateActors/viewerV1.ts';

import { afterRefusalV1 } from './afterRefusalV1.ts';
import { replayProbeV1 } from './replayProbeV1.ts';

const db = makeQueryDbVersion({ models: { replayProbe: replayProbeV1 } });

export const viewerV1 = makeActor({
  definition: defineAggregateActor({ name: 'viewer' }),
  version: 1,
  db,
  authentication: viewer.authentication,
  exposedModels: {},
  session: {},
  selections: { replayProbe: db.findMany(replayProbeV1) },
  contracts: { afterRefusal: afterRefusalV1 },
});
