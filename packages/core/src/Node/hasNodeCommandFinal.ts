import { getTableName, sql } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';

/** Keep the outer journal identity qualified when Drizzle renders a single-table selection. */
export function hasNodeCommandFinal(props: {
  originalIdExpression?: ReturnType<typeof sql<string>>;
  journal: SQLiteTable & { id: AnySQLiteColumn; pushIndex: AnySQLiteColumn };
  finalIndex: AnySQLiteColumn;
}) {
  const { journal, finalIndex, originalIdExpression } = props;
  const journalName = getTableName(journal);
  const originalId =
    originalIdExpression ??
    sql`${sql.identifier(journalName)}.${sql.identifier(journal.id.name)}`;
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${sql.identifier(journalName)} AS executed
    WHERE executed.${sql.identifier(journal.id.name)} = ${originalId}
      AND executed.${sql.identifier(finalIndex.name)} IS NOT NULL
  )`;
}
