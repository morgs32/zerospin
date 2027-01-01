import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { createReservationV2 } from './createReservationV2.ts';
import { independentReservationWorkV4 } from './independentReservationWorkV4.ts';
import { operatorV2 } from './operatorV2.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  actors: {
    operator: operatorV2,
  },

  external: { recordReservationWork: null },
  endSupport: ['observeReservationExpiry'],
  contracts: {
    observeReservationExpiry: null,
    createReservation: createReservationV2,
    performReservationWork: independentReservationWorkV4,
  },
});
