import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const holdReservationV1 = makeContract({
  definition: defineAggregateContract('holdReservation'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  operations: { create: reservationV1.operations.create },
  program: ({ payload, operations }) =>
    operations.create({
      resourceId: payload.reservationId,
      attributes: { expiresAt: 30_000 },
    }),
});
