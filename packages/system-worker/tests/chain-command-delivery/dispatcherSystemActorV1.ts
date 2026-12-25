import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { dispatchWithContinuation } from './dispatchServiceWithContinuationV1.ts';
import { dispatchServiceWorkV1 } from './dispatchServiceWorkV1.ts';

export const dispatcherSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: {
    dispatchWork: dispatchServiceWorkV1,
    dispatchWithContinuation,
  },
});
