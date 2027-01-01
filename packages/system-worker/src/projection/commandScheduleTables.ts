import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const commandScheduleDbConfig = makeDbConfig({
  tables: {
    commandSchedules: makeTable({
      name: 'commandSchedules',
      shape: {
        key: primitives.text({ primaryKey: true }),
        sourceIndex: primitives.integer(),
        dueAt: primitives.integer(),
        commandName: primitives.text(),
        contractVersion: primitives.integer(),
        payload: primitives.json({ schema: Schema.JsonObject }),
      },
    }),
  },
});
