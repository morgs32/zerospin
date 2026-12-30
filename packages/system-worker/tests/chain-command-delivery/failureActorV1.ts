import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';

import { dispatchWithContinuation } from './dispatchAggregateWithContinuationV1.ts';
import { failActorCommand } from './failActorCommandV1.ts';

export const failureActor = makeActor({
  definition: defineAggregateActor({ name: 'failure' }),
  version: 1,
  db: viewerV1.db,
  exposedModels: {},
  session: {},
  authentication: viewerV1.authentication,
  selections: {},
  contracts: { failActorCommand, dispatchWithContinuation },
});
