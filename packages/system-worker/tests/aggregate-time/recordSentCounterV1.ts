import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { external } from './sendCounterDefinitionV1.ts';

export const recordSentCounter = makeContract({
  definition: defineAggregateContract('recordSentCounter'),
  version: 1,
  payload: external.payload,
});
