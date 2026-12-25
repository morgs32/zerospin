import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

export const recordServiceValueV1 = makeContract({
  definition: defineServiceContract('recordValue'),
  version: 1,
  payload: { value: primitives.integer() },
});
