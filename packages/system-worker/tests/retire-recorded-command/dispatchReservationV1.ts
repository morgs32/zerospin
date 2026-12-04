import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

export const dispatchReservationV1 = makeServiceContractRelease(
  defineServiceContract('dispatchReservation'),
  {
    version: 1,
    payload: createReservationV1.payload,
    operations: {
      reserve: makeCommandOperation({
        destination: { service: reservationService, version: 1 },
        contract: createReservationV1,
      }),
    },
    program: ({ operations, payload }) => operations.reserve({ payload }),
  },
);
