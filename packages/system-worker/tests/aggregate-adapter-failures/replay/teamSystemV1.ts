import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { sendMessageV1 } from './sendMessageV1.ts';

export const teamSystemV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: { sendMessage: sendMessageV1 },
});
