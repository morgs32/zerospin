import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const directory = makeAggregate({
  definition: { name: 'directory' },
  version: 1,
  actors: {},
  api: {
    role: {
      input: Schema.Struct({ userId: Schema.String }),
      execute: () => Effect.succeed('writer'),
    },
  },
});
