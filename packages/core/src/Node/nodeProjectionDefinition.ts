import { quoteSqliteIdentifier } from '../drizzle/definition/compileSqliteTableDefinition.ts';
import type { IDatabaseDefinition } from '../drizzle/types.ts';

/**
 * Undoing a parent create checks its children, even with deferred foreign keys.
 * Declare the same lookups for Node predictions and subscribed Session replicas
 * so a fixed replica can also validate them before a writable open.
 */
export function nodeProjectionDefinition(
  definition: IDatabaseDefinition,
): IDatabaseDefinition {
  if (!definition.references.length) return definition;
  const names = new Set(
    definition.provisioning.flatMap(table => [
      table.name.toLowerCase(),
      ...table.indexes.map(index => index.name.toLowerCase()),
    ]),
  );
  const provisioning = definition.provisioning.map(table => {
    const indexes = [...table.indexes];
    for (const { source, sourceColumn, descriptor } of definition.references) {
      if (
        source.physicalName !== table.name ||
        descriptor.unique ||
        source.primaryKeyColumn === sourceColumn ||
        indexes.some(index => index.columns[0] === sourceColumn && !index.where)
      ) {
        continue;
      }
      let name = `node_reference_${table.name}_${sourceColumn}`;
      while (names.has(name.toLowerCase())) name += '_';
      names.add(name.toLowerCase());
      indexes.push(
        Object.freeze({
          name,
          columns: Object.freeze([sourceColumn]),
          unique: false,
          where: undefined,
          sql: `CREATE INDEX ${quoteSqliteIdentifier(name)} ON ${quoteSqliteIdentifier(table.name)} (${quoteSqliteIdentifier(sourceColumn)});`,
        }),
      );
    }
    return Object.freeze({ ...table, indexes: Object.freeze(indexes) });
  });
  return Object.freeze({
    ...definition,
    provisioning: Object.freeze(provisioning),
  });
}
