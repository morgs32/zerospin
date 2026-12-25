import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { prefixId } from '@zerospin/core/models/prefixId';
import { primitives } from '@zerospin/shapes';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { customerIdentity } from './customerIdentity.ts';

export const reserveSeatV1 = makeContract({
  definition: defineServiceContract('reserveSeat'),
  version: 1,
  payload: {
    bookedBy: customerIdentity.userId,
    expiresAt: primitives.integer(),
  },
  operations: { createReservation: reservationV1.operations.create },
  program: ({ payload, operations }) =>
    operations.createReservation({
      resourceId: prefixId(reservationV1, payload.bookedBy),
      attributes: { expiresAt: payload.expiresAt },
    }),
});
