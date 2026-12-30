import { upgradeService } from '@zerospin/core/service/make/makeService';

import { createReservationV2 } from './createReservationV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  branchFrom: reservationsV1,
  contracts: { createReservation: createReservationV2 },
});
