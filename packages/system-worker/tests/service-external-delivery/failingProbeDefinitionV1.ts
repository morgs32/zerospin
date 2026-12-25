import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const failingProbeDefinition = defineServiceExternalContract({
  name: 'failingProbe',
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  response: Schema.String,
});
