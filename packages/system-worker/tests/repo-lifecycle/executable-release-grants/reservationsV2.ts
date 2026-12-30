import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  rebuildFrom: reservationsV1,
  version: 2,
  contracts: { createReservation: null },
});
