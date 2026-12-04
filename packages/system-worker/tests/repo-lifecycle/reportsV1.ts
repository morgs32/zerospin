import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { completeCountV1 } from '../native-system-api/completeCountV1.ts';
import { countReservationsV1 } from '../native-system-api/countReservationsV1.ts';
import { requestCountV1 } from '../native-system-api/requestCountV1.ts';

export const reportsV1 = makeAggregateRelease(
  { name: 'reports' },
  {
    version: 1,
    models: {},
    actors: {},
    system: { requestCount: requestCountV1 },
    external: { countReservations: countReservationsV1 },
    contracts: { completeCount: completeCountV1 },
  },
);
