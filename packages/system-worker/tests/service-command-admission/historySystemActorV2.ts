import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { recordServiceValueV2 } from './recordServiceValueV2.ts';

export const historySystemActorV2 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 2,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: { recordValue: recordServiceValueV2 },
});
