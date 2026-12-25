import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { requestCountV1 } from '../native-system-api/requestCountV1.ts';

export const reportsSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: { requestCount: requestCountV1 },
});
