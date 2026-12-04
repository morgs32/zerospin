import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { primitives } from '@zerospin/shapes';

import { probeAggregateReservationWorkDefinitionV1 } from './probeAggregateReservationWorkDefinitionV1.ts';

export const requestProbeV1 = makeAggregateContractRelease(
  defineAggregateContract('requestProbe'),
  {
    version: 1,
    payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
    operations: {
      probe: probeAggregateReservationWorkDefinitionV1.externalOperation,
    },
    program: ({ payload, operations }) => operations.probe({ payload }),
  },
);
