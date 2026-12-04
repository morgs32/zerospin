import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

const dispatchReservation = makeServiceContractRelease(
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

export const dispatcherV2 = makeServiceRelease(
  { name: 'dispatcher' },
  { version: 2, models: {}, system: { dispatchReservation } },
);
