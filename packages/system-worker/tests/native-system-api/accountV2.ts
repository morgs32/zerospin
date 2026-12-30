import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV1 } from './accountV1.ts';
import { holderV2 } from './holderV2.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: accountV1,
  actors: {
    holder: holderV2,
    viewer: null,
  },

  external: { countReservations: null },
  contracts: {
    expireAggregateReservation: null,
    requestCount: null,
  },
  api: { accountSummary: null, countReservations: null },
});
