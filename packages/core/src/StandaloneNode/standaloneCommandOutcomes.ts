import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** The standalone executor owns the result missing from the selected resource delta. */
export const standaloneCommandOutcomes = sqliteTable(
  'standaloneCommandOutcomes',
  {
    aggregateIndex: integer().primaryKey(),
    pushIndex: integer().notNull().unique(),
    disposition: text().notNull(),
    result: text().notNull(),
    finalizedAt: integer().notNull(),
  },
);
