import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

export const recordAggregateProbeV1 = makeContract({
  definition: defineAggregateContract('recordAggregateProbe'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    observation: primitives.text(),
  },
  failures: {
    refused: ContractError.schema({ code: 'aggregate-probe-refused' }),
  },
  guard: ({ payload, failures }) =>
    payload.reservationId === 'rsv_refused'
      ? Effect.fail(failures.refused.make({ message: 'Probe refused' }))
      : Effect.void,
});
