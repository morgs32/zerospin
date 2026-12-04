import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import * as Schema from 'effect/Schema';

export const countReservationsDefinitionV1 = defineAggregateExternalContract({
  name: 'countReservations',
  version: 1,
  payload: {},
  response: Schema.Number,
});
