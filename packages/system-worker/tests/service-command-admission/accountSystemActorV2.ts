import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { recordAggregateValueV3 } from './recordAggregateValueV3.ts';

export const accountSystemActorV2 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 2,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: { recordValue: recordAggregateValueV3 },
});
