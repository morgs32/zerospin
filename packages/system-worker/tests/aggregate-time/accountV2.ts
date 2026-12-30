import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV1 } from './accountV1.ts';
import { observeTimeV2 } from './observeTimeV2.ts';
import { reservationManagerV2 } from './reservationManagerV2.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  branchFrom: accountV1,
  contracts: { observeTime: observeTimeV2 },
  actors: {
    reservationManager: reservationManagerV2,
  },
});
