import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { memberV2 } from './memberV2.ts';

export const adminV2 = makeActor({
  definition: defineAggregateActor({ name: 'admin' }),
  version: 2,
  db: makeQueryDbVersion({ models: {} }),
  authentication: memberV2.authentication,
  exposedModels: {},
  session: {},
  selections: {},
  contracts: {},
});
