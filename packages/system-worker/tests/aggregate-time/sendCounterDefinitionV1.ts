import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const external = defineAggregateExternalContract({
  name: 'sendCounter',
  version: 1,
  payload: { id: primitives.id({ abbreviation: 'ctr' }) },
  response: Schema.String,
});
