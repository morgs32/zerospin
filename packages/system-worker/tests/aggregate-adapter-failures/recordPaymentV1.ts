import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { payment } from './paymentV1.ts';

const reserve = makeCommandOperation({
  destination: { service: reservationService, version: 2 },
  contract: createReservationV1,
});
export function makeRecordPayment() {
  return makeContract({
    definition: defineAggregateContract('recordPayment'),
    version: 1,
    payload: {
      paymentId: primitives.id({ abbreviation: 'pay' }),
      decision: primitives.text(),
    },
    operations: { create: payment.operations.create, reserve },
    program: Effect.fn(function* ({ payload, operations }) {
      yield* operations.create({
        resourceId: payload.paymentId,
        attributes: { decision: payload.decision },
      });
      yield* operations.reserve({
        payload: { reservationId: 'rsv_pinned_payment', expiresAt: 60_000 },
      });
    }),
  });
}
