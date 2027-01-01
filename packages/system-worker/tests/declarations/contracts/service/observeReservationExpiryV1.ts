import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { reservationV1 } from '../../models/reservationV1.ts';

export const observeReservationExpiryV1 = makeContract({
  definition: defineServiceContract('observeReservationExpiry'),
  version: 1,
  payload: {
    resourceId: primitives.id({ abbreviation: 'rsv' }),
    dueAt: primitives.integer(),
  },
  operations: { observe: reservationV1.operations.update },
  program: ({ payload, operations }) =>
    operations.observe({
      resourceId: payload.resourceId,
      attributes: { expiresAt: payload.dueAt },
    }),
});
