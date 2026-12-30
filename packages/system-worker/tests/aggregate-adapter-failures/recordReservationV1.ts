import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';

import { payment } from './paymentV1.ts';

export const recordReservation = makeContinuation({
  definition: defineAggregateContract('recordReservation'),
  version: 1,
  continues: createReservationV1,
  models: {},
  operations: { create: payment.operations.create },
  program: ({ commandId, payload, outcome, operations }) =>
    outcome._tag === 'Success'
      ? operations.create({
          resourceId: `pay_${payload.reservationId}`,
          attributes: {
            decision: `reserved for ${payload.expiresAt}`,
            commandId,
          },
        })
      : Effect.void,
});
