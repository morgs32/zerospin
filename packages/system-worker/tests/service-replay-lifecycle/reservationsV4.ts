import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV1 } from '../service-replay/reservationsV1.ts';

import { bookingClerkV4 } from './bookingClerkV4.ts';

export const reservationsV4 = upgradeService({
  branchFrom: reservationsV1,
  version: 4,
  actors: { bookingClerk: bookingClerkV4 },
});
