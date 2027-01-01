import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { marketplaceV1 } from './marketplaceV1.ts';
import { marketplaceV2 } from './marketplaceV2.ts';

export const system = makeSystem({
  name: 'marketplace-payment',
  aggregates: {},
  services: {
    marketplace: {
      scheduleDispatcher: 1,
      releases: { 1: marketplaceV1, 2: marketplaceV2 },
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });
