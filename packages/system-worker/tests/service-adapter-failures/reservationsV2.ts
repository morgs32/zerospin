import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { operatorV2 } from './operatorV2.ts';
import { reservationsSystemActorV2 } from './reservationsSystemActorV2.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  actors: {
    system: reservationsSystemActorV2,
    operator: operatorV2,
  },

  external: { recordReservationWork: null },
  contracts: {
    performReservationWork: null,
    recordReservationWork: null,
    observeReservationExpiry: null,
  },
});
