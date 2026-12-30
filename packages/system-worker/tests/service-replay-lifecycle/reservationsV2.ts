import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV1 } from '../service-replay/reservationsV1.ts';

import { bookingClerkV4 } from './bookingClerkV4.ts';

export const reservationsV2 = upgradeService({
  rebuildFrom: reservationsV1,
  version: 2,
  actors: { bookingClerk: bookingClerkV4 },
});
