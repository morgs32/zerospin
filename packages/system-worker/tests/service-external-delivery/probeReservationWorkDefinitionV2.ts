import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const probeReservationWorkDefinitionV2 = defineServiceExternalContract({
  name: 'probeReservationWork',
  version: 2,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    mode: primitives.enum({
      values: ['success', 'failure', 'invalid-response'],
    }),
  },
  response: Schema.Struct({
    providerVersion: Schema.Number,
    reservationId: Schema.String,
  }),
});
