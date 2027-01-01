import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const probeReservationWorkDefinitionV1 = defineServiceExternalContract({
  name: 'probeReservationWork',
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    userId: primitives.id({ abbreviation: 'usr', nullable: true }),
    mode: primitives.enum({
      values: ['success', 'failure', 'invalid-response', 'held'],
    }),
  },
  response: Schema.NullOr(Schema.String),
});
