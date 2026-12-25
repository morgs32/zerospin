import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { receiveCommandV1 } from '../contracts/receiveCommandV1.ts';

export const accountSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: { receiveCommand: receiveCommandV1 },
});
