import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const probeAggregateReservationWorkDefinitionV1 =
  defineAggregateExternalContract({
    name: 'probeAggregateReservationWork',
    version: 1,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
    },
    response: Schema.Unknown,
  });
