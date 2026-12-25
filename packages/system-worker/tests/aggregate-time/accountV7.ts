import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountSystemActorV7 } from './accountSystemActorV7.ts';
import { accountV2 } from './accountV2.ts';

export const accountV7 = upgradeAggregate({
  version: 7,
  branchFrom: accountV2,
  actors: {
    system: accountSystemActorV7,
  },
  contracts: { observeTime: null },
});
