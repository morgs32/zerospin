import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const completeAggregateReservation = makeContinuation({
  definition: defineAggregateContract('completeAggregateReservation'),
  version: 1,
  continues: createReservationV1,
  models: {},
  operations: { update: reservationV1.operations.update },
  program: ({ payload, outcome, operations }) =>
    operations.update({
      resourceId: payload.reservationId,
      attributes: {
        expiresAt: outcome._tag === 'Success' ? payload.expiresAt : 0,
      },
    }),
});
