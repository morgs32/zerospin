import { upgradeService } from '@zerospin/core/service/make/makeService';

import { operatorV2 } from '../declarations/serviceActors/operatorV2.ts';

import { completeReservationProbeV2 } from './completeReservationProbeV2.ts';
import { externalProbeLayer } from './externalProbeControls.ts';
import { failingProbeV2 } from './failingProbeV2.ts';
import { probeReservationWorkV2 } from './probeReservationWorkV2.ts';
import { recordFailedProbeV2 } from './recordFailedProbeV2.ts';
import { recordPinnedProbe } from './recordPinnedProbeV1.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  layer: externalProbeLayer(2),
  extensions: {
    recordReservationObservation: null,
    performReservationWork: null,
  },
  actors: {
    operator: operatorV2,
  },
  system: {
    requestReservationUsername: null,
    recordFailedProbe: recordFailedProbeV2,
    failingProbe: failingProbeV2,
  },
  contracts: {
    requestReservationUsername: null,
    rejectProbeObservation: null,
    completeReservationProbe: completeReservationProbeV2,
    recordPinnedProbe,
  },
  external: {
    failingProbe: null,
    probeReservationWork: probeReservationWorkV2,
  },
});
