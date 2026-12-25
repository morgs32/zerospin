import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

export const refuseReplayV1 = makeContract({
  definition: defineAggregateContract('refuseReplay'),
  version: 1,
  payload: { phase: primitives.text() },
  failures: { refused: ContractError.schema({ code: 'replay-refused' }) },
  program: () => Effect.void,
});
