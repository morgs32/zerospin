import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

export const completeLookupV1 = makeContract({
  definition: defineServiceContract('completeLookup'),
  version: 1,
  payload: {},
});
