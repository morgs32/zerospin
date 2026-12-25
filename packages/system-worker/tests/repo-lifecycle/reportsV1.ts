import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { completeCountV1 } from '../native-system-api/completeCountV1.ts';
import { countReservationsV1 } from '../native-system-api/countReservationsV1.ts';

import { reportsSystemActorV1 } from './reportsSystemActorV1.ts';

export const reportsV1 = makeAggregate({
  definition: { name: 'reports' },
  version: 1,
  models: {},
  actors: {
    system: reportsSystemActorV1,
  },

  external: { countReservations: countReservationsV1 },
  contracts: { completeCount: completeCountV1 },
});
