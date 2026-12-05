import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { accountV1 } from '../aggregate-time/accountV1.ts';
import { accountV2 } from '../aggregate-time/accountV2.ts';
import { reservationsV2 } from '../chain-command-delivery/reservationsV2.ts';
import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { accountV3 } from './accountV3.ts';

export function pinnedOlderConfig() {
  return makeConfig({
    system: makeSystem({
      name: 'service-publication',
      aggregates: { account: { releases: { 1: accountV1, 2: accountV2 } } },
      services: { reservations: { releases: { 1: reservationsV1 } } },
    }),
  });
}

export const system = makeSystem({
  name: 'service-publication',
  aggregates: { account: { releases: { 3: accountV3 } } },
  services: { reservations: { releases: { 2: reservationsV2 } } },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd fixture loader imports the default config.
export default makeConfig({ system });
