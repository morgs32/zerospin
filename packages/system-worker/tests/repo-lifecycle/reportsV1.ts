import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { countReservationsV1 } from '../native-system-api/countReservationsV1.ts';
import { requestCountV1 } from '../native-system-api/requestCountV1.ts';
import { reservationCountV1 } from '../native-system-api/reservationCountV1.ts';

export const reportsV1 = makeAggregate({
  definition: { name: 'reports' },
  actors: {},
  version: 1,
  models: { reservationCount: reservationCountV1 },
  contracts: { requestCount: requestCountV1 },

  external: { countReservations: countReservationsV1 },
});
