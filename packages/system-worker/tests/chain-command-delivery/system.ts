import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise Shopping's actual User command operations.
import { userAggregateReleaseV1 } from '../../../../examples/shopping/src/zerospin/aggregates/user/userAggregateReleaseV1.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise Shopping's actual Marketplace command operations.
import { marketplaceServiceReleaseV1 } from '../../../../examples/shopping/src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';

import { accountV1 } from './accountV1.ts';
import { accountV2 } from './accountV2.ts';
import { dispatcherV1 } from './dispatcherV1.ts';
import { reservationsV2 } from './reservationsV2.ts';

export const system = makeSystem({
  name: 'service-publication',

  aggregates: {
    account: { releases: { 1: accountV1, 2: accountV2 } },
    user: { releases: { 1: userAggregateReleaseV1 } },
  },
  services: {
    dispatcher: { releases: { 1: dispatcherV1 } },
    marketplace: {
      releases: { 1: marketplaceServiceReleaseV1 },
      scheduleDispatcher: 1,
    },
    reservations: { releases: { 2: reservationsV2 } },
  },
});

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });
