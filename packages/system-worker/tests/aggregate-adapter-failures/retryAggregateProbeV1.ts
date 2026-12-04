import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';

import { probeAggregateReservationWorkDefinitionV1 } from './probeAggregateReservationWorkDefinitionV1.ts';

export const retryAggregateProbeV1 = makeAggregateContractRelease(
  defineAggregateContract('retryAggregateProbe'),
  {
    version: 1,
    payload: probeAggregateReservationWorkDefinitionV1.payload,
    operations: {
      probe: probeAggregateReservationWorkDefinitionV1.externalOperation,
    },
    program: ({ payload, operations }) => operations.probe({ payload }),
  },
);
