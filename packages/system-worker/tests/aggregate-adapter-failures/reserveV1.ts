import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { primitives } from '@zerospin/shapes';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const reserveV1 = makeAggregateContractRelease(
  defineAggregateContract('reserve'),
  {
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
  },
);
