import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { program } from './program.ts';

export const adaptPayloadV1 = makeContract({
  definition: defineAggregateContract('adaptPayload'),
  version: 1,
  payload: { value: primitives.integer() },
  program,
});
