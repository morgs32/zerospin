import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { reservationsV1 } from '../../../../packages/system-worker/tests/service-publication/reservationsV1.ts';

import { reservationsV2 } from './reservationsV2.ts';

export const system = makeSystem({
  name: 'service-rebuild',
  aggregates: {},
  services: {
    reservations: { releases: { 1: reservationsV1, 2: reservationsV2 } },
  },
});

export function pinnedOlderConfig() {
  return makeConfig({
    system: makeSystem({
      ...system,
      services: { reservations: { releases: { 1: reservationsV1 } } },
    }),
  });
}

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });
