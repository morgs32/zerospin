import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountSystemActorV3 } from './accountSystemActorV3.ts';
import { accountV1 } from './accountV1.ts';
import { failureActorV2 } from './failureActorV2.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  branchFrom: accountV1,
  actors: {
    system: accountSystemActorV3,
    failure: failureActorV2,
  },

  contracts: {
    dispatchWithContinuation: null,
    completeAggregateReservation: null,
  },
});
