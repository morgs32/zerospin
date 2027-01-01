import { defineAggregateContract } from '@zerospin/sdk';
import { makeContinuation } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { confirmDrainDefinitionV1 } from './confirmDrainDefinitionV1.ts';

export const recordDrainV1 = makeContinuation({
  definition: defineAggregateContract('recordDrain'),
  version: 1,
  continues: confirmDrainDefinitionV1,
  models: {},
  operations: {},
  program: () => Effect.void,
});
