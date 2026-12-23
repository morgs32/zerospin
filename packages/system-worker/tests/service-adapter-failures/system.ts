import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { registerReservationWorkV3 } from './performReservationWorkV3.ts';
import { reservationsV2 } from './reservationsV2.ts';

// V1 resolves later payloads even though the second release drops this command.
registerReservationWorkV3();

export const system = makeSystem({
  name: 'service-publication',
  aggregates: {},
  services: {
    reservations: {
      releases: { 1: reservationsV1, 2: reservationsV2 },
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });
