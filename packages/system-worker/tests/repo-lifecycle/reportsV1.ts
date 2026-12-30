import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { countReservationsV1 } from '../native-system-api/countReservationsV1.ts';
import { reservationCountV1 } from '../native-system-api/reservationCountV1.ts';

import { reportsSystemActorV1 } from './reportsSystemActorV1.ts';

export const reportsV1 = makeAggregate({
  definition: { name: 'reports' },
  version: 1,
  models: { reservationCount: reservationCountV1 },
  actors: {
    system: reportsSystemActorV1,
  },

  external: { countReservations: countReservationsV1 },
});
