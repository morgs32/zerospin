import {
  AggregateHistoryCommandSchema,
  ServiceHistoryCommandSchema,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

// The newest retained row is also the durable high-water mark. A Chain always
// retains its newest window locally, even when the prefix moves to Archives.
export const actorCommandHistoryDbConfig = makeDbConfig({
  tables: {
    commands: makeTable({
      name: 'commands',
      shape: {
        actorCommandIndex: primitives.integer({ primaryKey: true }),
        command: primitives.json({
          schema: Schema.Union([
            AggregateHistoryCommandSchema,
            ServiceHistoryCommandSchema,
          ]),
        }),
      },
    }),
  },
});
