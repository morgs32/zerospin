import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { dispatchReservationV1 } from './dispatchReservationV1.ts';

export const dispatcherSystemActorV2 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 2,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: { dispatchReservation: dispatchReservationV1 },
});
