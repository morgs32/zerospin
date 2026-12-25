import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { operatorV3 } from './operatorV3.ts';
import { reservationsSystemActorV3 } from './reservationsSystemActorV3.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  actors: {
    system: reservationsSystemActorV3,
    operator: operatorV3,
  },

  external: { recordReservationWork: null },
  contracts: {
    performReservationWork: null,
    recordReservationWork: null,
    observeReservationExpiry: null,
  },
});
