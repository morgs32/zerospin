import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV2 } from './accountV2.ts';

export const accountV7 = upgradeAggregate({
  version: 7,
  branchFrom: accountV2,
  actors: { reservationManager: null },
  endSupport: ['reserveBatch'],
});
