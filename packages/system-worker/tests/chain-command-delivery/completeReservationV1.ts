import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

export const completeReservation = makeContract({
  definition: defineServiceContract('completeReservation'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    expiresAt: primitives.integer(),
    confirmation: primitives.integer(),
  },
});
