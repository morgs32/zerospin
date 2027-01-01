import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

export const actorScheduleDbConfig = makeDbConfig({
  tables: {
    actorSchedules: makeTable({
      name: 'actorSchedules',
      shape: {
        id: primitives.text({ primaryKey: true }),
        key: primitives.text(),
        sourceIndex: primitives.integer(),
        dueAt: primitives.integer(),
        commandName: primitives.text(),
        contractVersion: primitives.integer(),
        payload: primitives.text(),
        offered: primitives.boolean({ defaultValue: false }),
        admitted: primitives.boolean({ defaultValue: false }),
      },
    }),
  },
});
