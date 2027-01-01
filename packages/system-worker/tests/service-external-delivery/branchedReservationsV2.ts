import { upgradeService } from '@zerospin/core/service/make/makeService';

import { externalProbeLayer } from '../../../../tests/support/controlledExternalProbe.ts';

import { reservationsV1 } from './reservationsV1.ts';

export const branchedReservationsV2 = upgradeService({
  version: 2,
  branchFrom: reservationsV1,
  layer: externalProbeLayer(2),
  contracts: { dispatchReservationProbe: null },
  extensions: { dispatchReservationProbe: null },
  external: { probeReservedUser: null },
  endSupport: ['dispatchReservationProbe'],
});
