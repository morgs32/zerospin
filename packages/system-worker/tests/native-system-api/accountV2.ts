import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountSystemActorV3 } from './accountSystemActorV3.ts';
import { accountV1 } from './accountV1.ts';
import { holderV2 } from './holderV2.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: accountV1,
  actors: {
    system: accountSystemActorV3,
    holder: holderV2,
    viewer: null,
  },

  external: { countReservations: null },
  contracts: {
    expireAggregateReservation: null,
    countReservations: null,
    requestCount: null,
    completeCount: null,
  },
  api: { accountSummary: null, countReservations: null },
});
