import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { Effect, Schema } from 'effect';

export const readCommandIdV1 = makeContract({
  definition: defineServiceContract('readCommandId'),
  version: 1,
  payload: {},
  result: Schema.String,
  program: () => Effect.succeed('executed'),
});
