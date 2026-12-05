import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { dispatcherV2 } from './dispatcherV2.ts';

export const system = makeSystem({
  name: 'service-publication',
  aggregates: {},
  services: {
    dispatcher: { releases: { 2: dispatcherV2 } },
    reservations: { releases: { 1: reservationsV1 } },
  },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd fixture loader imports the default config.
export default makeConfig({ system });
