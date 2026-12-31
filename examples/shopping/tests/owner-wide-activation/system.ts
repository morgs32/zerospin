import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import { marketplaceV1 } from './marketplaceV1.ts';
import { userV1 } from './userV1.ts';

export const system = makeSystem({
  name: 'shopping-owner-wide-activation',
  aggregates: { user: { releases: { 1: userV1 } } },
  services: { marketplace: { releases: { 1: marketplaceV1 } } },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd config alias supplies this scenario's System.
export default makeConfig({ system });
