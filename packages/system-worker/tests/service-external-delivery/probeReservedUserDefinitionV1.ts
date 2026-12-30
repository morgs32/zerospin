import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const probeReservedUserDefinitionV1 = defineServiceExternalContract({
  name: 'probeReservedUser',
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
  },
  response: Schema.NumberFromString,
});
