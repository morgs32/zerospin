import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV1 } from './accountV1.ts';
import { failureActorV3 } from './failureActorV3.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  branchFrom: accountV1,
  actors: {
    failure: failureActorV3,
  },

  contracts: {
    dispatchWithContinuation: null,
  },
  endSupport: ['dispatchWithContinuation'],
});
