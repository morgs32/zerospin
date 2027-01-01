import { defineAggregateExternalContract } from '@zerospin/sdk';
import * as Schema from 'effect/Schema';

export const confirmDrainDefinitionV1 = defineAggregateExternalContract({
  name: 'confirmDrain',
  version: 1,
  payload: {},
  response: Schema.Literal('confirmed'),
});
