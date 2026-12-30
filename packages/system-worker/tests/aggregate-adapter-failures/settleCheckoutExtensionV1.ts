import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { checkoutAuthorization } from './checkoutAuthorizationDefinitionV1.ts';
import { recordReservation } from './recordReservationV1.ts';
import type { makeSettleCheckout } from './settleCheckoutV1.ts';

export function makeSettleCheckoutExtension(
  settleCheckout: ReturnType<typeof makeSettleCheckout>,
) {
  return makeAggregateContractExtension(settleCheckout, {
    models: {},
    operations: {
      authorize: checkoutAuthorization.externalOperation,
      reserve: makeCommandOperation({
        destination: { service: reservationService, version: 2 },
        contract: createReservationV1,
        continuation: recordReservation,
      }),
    },
    program: Effect.fn(function* ({ payload, operations }) {
      yield* operations.authorize({
        payload: { paymentId: payload.paymentId },
      });
      yield* operations.reserve({
        payload: {
          reservationId: 'rsv_checkout',
          expiresAt: payload.expiresAt,
        },
      });
    }),
  });
}
