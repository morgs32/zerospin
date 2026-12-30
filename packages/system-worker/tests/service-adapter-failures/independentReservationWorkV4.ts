import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

// A matching name on a separate lineage cannot handle the v1 payload.
export const independentReservationWorkV4 = makeContract({
  definition: defineServiceContract('performReservationWork'),
  version: 4,
  payload: {
    id: primitives.id({ abbreviation: 'rsv' }),
    until: primitives.integer(),
  },
  operations: { reserve: reservationV1.operations.create },
  program: ({ payload, operations }) =>
    operations.reserve({
      resourceId: payload.id,
      attributes: { expiresAt: payload.until },
    }),
});
