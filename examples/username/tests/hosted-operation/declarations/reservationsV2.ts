import { upgradeService } from '@zerospin/core/service/make/makeService';

import { externalProbeLayer } from '../../../../../tests/support/controlledExternalProbe.ts';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';
import { probeReservationWorkV2 } from './probeReservationWorkV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  layer: externalProbeLayer(2),
  contracts: {
    requestReservationUsername: null,
    performReservationWork: performReservationWorkV2,
  },
  external: { probeReservationWork: probeReservationWorkV2 },
});
