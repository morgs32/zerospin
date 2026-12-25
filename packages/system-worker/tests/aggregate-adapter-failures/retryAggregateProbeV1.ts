import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { probeAggregateReservationWorkDefinitionV1 } from './probeAggregateReservationWorkDefinitionV1.ts';

export const retryAggregateProbeV1 = makeContract({
  definition: defineAggregateContract('retryAggregateProbe'),
  version: 1,
  payload: probeAggregateReservationWorkDefinitionV1.payload,
  operations: {
    probe: probeAggregateReservationWorkDefinitionV1.externalOperation,
  },
  program: ({ payload, operations }) => operations.probe({ payload }),
});
