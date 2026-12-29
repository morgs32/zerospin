import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { viewerV1 as viewer } from './viewerV1.ts';

const accountQueries = makeQueryDbVersion({ models: {} });

export const accountAuditorV1 = makeActor({
  definition: defineAggregateActor({ name: 'auditor' }),
  version: 1,
  db: accountQueries,
  exposedModels: {},
  session: {},
  authentication: viewer.authentication,
  selections: {},
  contracts: {},
});
