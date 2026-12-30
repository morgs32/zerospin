import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { replayProbeV1 } from './replayProbeV1.ts';

export const sendMessageV1 = makeContract({
  definition: defineAggregateContract('sendMessage'),
  version: 1,
  payload: { sender: primitives.text() },
  result: Schema.String,
  operations: { send: replayProbeV1.operations.create },
  program: ({ operations, payload }) =>
    operations
      .send({
        resourceId: `rpl_message_${payload.sender}`,
        attributes: { observation: payload.sender },
      })
      .pipe(Effect.as(payload.sender)),
});
