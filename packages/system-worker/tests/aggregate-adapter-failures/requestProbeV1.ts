import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { probeAggregateReservationWorkDefinitionV1 } from './probeAggregateReservationWorkDefinitionV1.ts';

export const requestProbeV1 = makeContract({
  definition: defineAggregateContract('requestProbe'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  operations: {
    probe: probeAggregateReservationWorkDefinitionV1.externalOperation,
  },
  program: ({ payload, operations }) => operations.probe({ payload }),
});
