import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { reservationV1 } from './reservationV1.ts';

export const createReservationV1 = makeContract({
  definition: defineServiceContract('createReservation'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    expiresAt: primitives.integer(),
  },
  operations: { create: reservationV1.operations.create },
  program: ({ payload, operations }) =>
    operations.create({
      resourceId: payload.reservationId,
      attributes: { expiresAt: payload.expiresAt },
    }),
});
