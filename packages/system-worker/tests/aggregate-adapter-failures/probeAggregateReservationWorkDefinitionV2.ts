import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const probeAggregateReservationWorkDefinitionV2 =
  defineAggregateExternalContract({
    name: 'probeAggregateReservationWork',
    version: 2,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
    },
    response: Schema.Struct({
      providerVersion: Schema.Number,
      reservationId: Schema.String,
    }),
  });
