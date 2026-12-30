import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { reservationService } from '../declarations/services/reservationService.ts';

import { completeExtendedReservation } from './completeExtendedReservationV1.ts';
import { completeReservation } from './completeReservationV1.ts';
import { confirmReservation } from './confirmReservationV1.ts';

const reserve = makeCommandOperation({
  destination: { service: reservationService, version: 2 },
  contract: confirmReservation,
  continuation: completeReservation,
});
const reserveWithOffset = makeCommandOperation({
  destination: reserve.destination,
  contract: reserve.contract,
  continuation: completeExtendedReservation,
});
export const dispatchWithContinuation = makeContract({
  definition: defineServiceContract('dispatchWithContinuation'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    expiresAt: primitives.integer(),
  },
  operations: { reserve },
  program: Effect.fn(function* ({ payload, operations }) {
    if (payload.expiresAt <= 0) yield* operations.reserve({ payload });
  }),
});
export const dispatchOffset = makeServiceContractExtension(
  dispatchWithContinuation,
  {
    models: {},
    operations: { reserveWithOffset },
    program: Effect.fn(function* ({ payload, operations }) {
      if (payload.expiresAt > 0) {
        yield* operations.reserveWithOffset({ payload });
      }
    }),
  },
);
