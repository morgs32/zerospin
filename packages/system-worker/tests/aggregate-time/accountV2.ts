import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountSystemActorV2 } from './accountSystemActorV2.ts';
import { accountV1 } from './accountV1.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  branchFrom: accountV1,
  actors: {
    system: accountSystemActorV2,
  },
  contracts: { reserveBatch: null },
});
