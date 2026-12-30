import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV2 } from './reservationsV2.ts';

export const reservationsV3 = upgradeService({
  rebuildFrom: reservationsV2,
  version: 3,
  actors: { bookingClerk: null },
  endSupport: ['bookClerkReservation'],
});
