import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { branchedReservationsV2 } from './branchedReservationsV2.ts';
import { reservationsV1 } from './reservationsV1.ts';
import { reservationsV2 } from './reservationsV2.ts';
import { usersV1 } from './usersV1.ts';

export const system = makeSystem({
  name: 'service-publication',
  aggregates: {},
  services: {
    reservations: {
      releases: { 1: reservationsV1, 2: reservationsV2 },
    },
    users: { releases: { 1: usersV1 } },
  },
});

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });

/** The first executable predates registration of reservations@2. */
export function pinnedOlderConfig() {
  return makeConfig({
    system: makeSystem({
      ...system,
      services: {
        ...system.services,
        reservations: { releases: { 1: reservationsV1 } },
      },
    }),
  });
}

export function pinnedBranchConfig() {
  return makeConfig({
    system: makeSystem({
      ...system,
      services: {
        ...system.services,
        reservations: {
          releases: { 1: reservationsV1, 2: branchedReservationsV2 },
        },
      },
    }),
  });
}
