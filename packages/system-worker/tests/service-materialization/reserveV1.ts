import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

export const reserve = makeContract({
  definition: defineServiceContract('reserve'),
  version: 1,
  payload: {},
  operations: { create: reservation.operations.create },
  program: ({ operations }) =>
    operations.create({
      resourceId: 'rsv_one',
      attributes: { expiresAt: 500 },
    }),
});
