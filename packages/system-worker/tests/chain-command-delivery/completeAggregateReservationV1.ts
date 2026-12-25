import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

export const completeAggregateReservation = makeContract({
  definition: defineAggregateContract('completeAggregateReservation'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  failures: {
    refused: ContractError.schema({ code: 'aggregate-continuation-refused' }),
  },
  program: Effect.fn(function* ({ failures }) {
    return yield* failures.refused.make({
      message: 'Aggregate continuation refused',
    });
  }),
});
