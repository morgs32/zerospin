import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { receiveCommandV1 } from '../declarations/contracts/receiveCommandV1.ts';

import { dispatchWithContinuation } from './dispatchAggregateWithContinuationV1.ts';
import { dispatchAggregateWorkV1 } from './dispatchAggregateWorkV1.ts';

export const accountSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: {
    dispatchWork: dispatchAggregateWorkV1,
    dispatchWithContinuation,
    receiveCommand: receiveCommandV1,
  },
});
