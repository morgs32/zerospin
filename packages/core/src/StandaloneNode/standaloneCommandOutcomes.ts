import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import type { CommandOutcomeSchema } from '../contracts/CommandOutcomeSchema.ts';

/** The standalone executor owns the result missing from the selected resource delta. */
export const standaloneCommandOutcomes = sqliteTable(
  'standaloneCommandOutcomes',
  {
    aggregateIndex: integer().primaryKey(),
    pushIndex: integer().notNull().unique(),
    outcome: text({ mode: 'json' })
      .$type<typeof CommandOutcomeSchema.Encoded>()
      .notNull(),
  },
);
