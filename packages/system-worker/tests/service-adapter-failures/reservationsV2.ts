import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { createReservationV2 } from './createReservationV2.ts';
import { operatorV2 } from './operatorV2.ts';
import { recordReservationObservationV2 } from './recordReservationObservationV2.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  actors: { operator: operatorV2 },
  system: {
    createReservation: createReservationV2,
    recordReservationObservation: recordReservationObservationV2,
    performReservationWork: null,
  },
  external: { recordReservationWork: null },
  contracts: {
    performReservationWork: null,
    recordReservationWork: null,
    observeReservationExpiry: null,
  },
});
