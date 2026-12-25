import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

export const recordPinnedProbe = makeContract({
  definition: defineServiceContract('recordPinnedProbe'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
});
