import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

export const failActorCommand = makeContract({
  definition: defineAggregateContract('failActorCommand'),
  version: 1,
  payload: { note: primitives.text() },
  failures: {
    refused: ContractError.schema({ code: 'actor-command-refused' }),
  },
  program: Effect.fn(function* ({ failures, payload }) {
    if (payload.note === 'throw') throw new Error('Actor execution defect');
    return yield* failures.refused.make({ message: 'Actor command refused' });
  }),
});
