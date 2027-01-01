import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { reservationsV1 } from './reservationsV1.ts';
import { reservationsV2 } from './reservationsV2.ts';

export function makeReservationSystem(dispatcher: number) {
  return makeSystem({
    name: 'service-scheduled-admission',
    aggregates: {},
    services: {
      reservations: {
        releases: { 1: reservationsV1, 2: reservationsV2 },
        scheduleDispatchers: { reminder: dispatcher },
      },
    },
  });
}

export const system = makeReservationSystem(1);

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });
