import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

export const recordFailedProbeV2 = makeContract({
  definition: defineServiceContract('recordFailedProbe'),
  version: 2,
  payload: {},
});
