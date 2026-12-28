import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import * as Effect from 'effect/Effect';

import { postV1 } from './contracts/postV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { writerV1 } from './writerV1.ts';

export const roomV1 = makeAggregate({
  definition: defineAggregate({ name: 'room' }),
  version: 1,
  models: { message: messageV1 },
  actors: { writer: writerV1 },
  external: {},
  extensions: {
    post: makeAggregateContractExtension(postV1, {
      models: {},
      operations: {},
      program: Effect.fn(function* ({ payload, failures }) {
        if (payload.body.length > 5) {
          return yield* failures.tooLong.make({
            message: 'At most five characters.',
          });
        }
      }),
    }),
  },
});
