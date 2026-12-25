import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

export const recordVersionedAggregateProbeV1 = makeContract({
  definition: defineAggregateContract('recordVersionedAggregateProbe'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    observation: primitives.text(),
  },
});
