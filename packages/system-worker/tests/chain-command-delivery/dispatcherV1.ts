import { makeService } from '@zerospin/core/service/make/makeService';

import { completeReservation } from './completeReservationV1.ts';
import { dispatcherSystemActorV1 } from './dispatcherSystemActorV1.ts';
import { dispatchOffset } from './dispatchServiceWithContinuationV1.ts';
import { recordReservationRefusal } from './recordReservationRefusalV1.ts';

export const dispatcherV1 = makeService({
  definition: { name: 'dispatcher' },
  version: 1,
  models: {},
  actors: {
    system: dispatcherSystemActorV1,
  },
  extensions: { dispatchWithContinuation: dispatchOffset },

  external: {},
  contracts: { completeReservation, recordReservationRefusal },
});
