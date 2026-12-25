import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV1 } from './accountV1.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  branchFrom: accountV1,
  actors: { failure: null },
  system: { dispatchWithContinuation: null },
  contracts: {
    failActorCommand: null,
    dispatchWithContinuation: null,
    completeAggregateReservation: null,
  },
});
