import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

export const preferencesV1 = makeContract({
  definition: defineServiceContract('preferences'),
  version: 1,
  payload: {
    book: primitives.boolean(),
    showReservations: primitives.boolean(),
    showName: primitives.boolean(),
  },
});
