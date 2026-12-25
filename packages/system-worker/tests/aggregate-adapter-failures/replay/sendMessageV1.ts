import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const sendMessageV1 = makeContract({
  definition: defineAggregateContract('sendMessage'),
  version: 1,
  payload: { sender: primitives.text() },
  result: Schema.String,
  program: ({ payload }) => Effect.succeed(payload.sender),
});
