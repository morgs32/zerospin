import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

export const failingProbeV2 = makeContract({
  definition: defineServiceContract('failingProbe'),
  version: 2,
  payload: {},
});
