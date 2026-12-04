import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { bookV1 } from './bookV1.ts';

export function bookingExtension(reservationVersion: 1 | 2) {
  return makeServiceContractExtension(bookV1, {
    models: {},
    operations: {
      reserve: makeCommandOperation({
        destination: {
          service: reservationService,
          version: reservationVersion,
        },
        contract: createReservationV1,
      }),
    },
    program: ({ operations, payload }) => operations.reserve({ payload }),
  });
}
