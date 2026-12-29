import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { approveEventV1 } from './approveEventV1.ts';

export function approveEventExtension(reservationVersion: 1 | 2) {
  return makeServiceContractExtension(approveEventV1, {
    models: {},
    operations: {
      reserveRoom: makeCommandOperation({
        destination: {
          service: reservationService,
          version: reservationVersion,
        },
        contract: createReservationV1,
      }),
    },
    program: Effect.fn('approveEventExtension')(function* (props) {
      const { payload, operations } = props;
      if (payload.venue !== 'room') return;
      yield* operations.reserveRoom({
        payload: {
          reservationId: `rsv_${payload.eventId}`,
          expiresAt: payload.endsAt,
        },
      });
    }),
  });
}
