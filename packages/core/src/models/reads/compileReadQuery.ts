import { getColumns, sql } from 'drizzle-orm';
import { durableSQLiteCodecs } from 'drizzle-orm/durable-sqlite/codecs';
import type {
  BuildRelationalQueryResult,
  DBQueryConfig,
  TableRelationalConfig,
  TablesRelationalConfig,
} from 'drizzle-orm/relations';
import { SQLiteDialect } from 'drizzle-orm/sqlite-core/dialect';
import { npmVersion } from 'drizzle-orm/version';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { makeDbConfig } from '../../drizzle/make/makeDbConfig/makeDbConfig.ts';
import { projectModelSpec } from '../../system/project/projectModelSpec.ts';
import {
  aggregateSourceModel,
  assertSelectionIdFilter,
  resolveModels,
  resourceTable,
  type IModelDeclarations,
} from '../selectionModels.ts';
import type { IAnyModels } from '../types.ts';

import type { IReadQuery } from './ReadQuerySchema.ts';

function readRecord(value: unknown): Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    throw new Error('Read options must contain plain declarative objects');
  }
  if (Schema.is(Schema.Record(Schema.String, Schema.Unknown))(value)) {
    return value;
  }
  throw new Error('Read options must contain declarative records');
}

/** Copy literal values while refusing SQL wrappers, placeholders, callbacks, and cycles. */
function normalizeLiteral(value: unknown, ancestors: Set<object>): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return new Date(value);
  }
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (typeof value !== 'object' || value === null || ancestors.has(value)) {
    throw new Error('Read filters must contain serializable literal values');
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map(item => normalizeLiteral(item, ancestors));
    }
    const record = readRecord(value);
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map(key => [key, normalizeLiteral(record[key], ancestors)]),
    );
  } finally {
    ancestors.delete(value);
  }
}

function normalizeFieldFilter(value: unknown, ancestors: Set<object>): unknown {
  if (typeof value !== 'object' || value === null) {
    return normalizeLiteral(value, ancestors);
  }
  const filter = readRecord(value);
  if (ancestors.has(filter)) throw new Error('Read filters must not be cyclic');
  ancestors.add(filter);
  try {
    const normalized: Record<string, unknown> = {};
    mapValues(filter, (operand, operator) => {
      if (
        ![
          'NOT',
          'AND',
          'OR',
          'isNull',
          'isNotNull',
          'in',
          'notIn',
          'like',
          'notLike',
          'eq',
          'ne',
          'gt',
          'gte',
          'lt',
          'lte',
        ].includes(operator)
      ) {
        throw new Error(`Unsupported read field filter ${operator}`);
      }
      if (operand === undefined) return;
      if (operator === 'NOT') {
        normalized[operator] = normalizeFieldFilter(operand, ancestors);
      } else if (operator === 'AND' || operator === 'OR') {
        if (!Array.isArray(operand)) {
          throw new Error(`Read filter ${operator} must be an array`);
        }
        normalized[operator] = operand.map(item =>
          normalizeFieldFilter(item, ancestors),
        );
      } else if (operator === 'isNull' || operator === 'isNotNull') {
        if (operand !== true) {
          throw new Error(`Read filter ${operator} must be true`);
        }
        normalized[operator] = true;
      } else if (['in', 'notIn'].includes(operator)) {
        if (!Array.isArray(operand)) {
          throw new Error(`Read filter ${operator} must be an array`);
        }
        normalized[operator] = normalizeLiteral(operand, ancestors);
      } else if (['like', 'notLike'].includes(operator)) {
        if (typeof operand !== 'string') {
          throw new Error(`Read filter ${operator} must be a string`);
        }
        normalized[operator] = operand;
      } else if (['eq', 'ne', 'gt', 'gte', 'lt', 'lte'].includes(operator)) {
        normalized[operator] = normalizeLiteral(operand, ancestors);
      } else {
        throw new Error(`Unsupported read field filter ${operator}`);
      }
    });
    return Object.fromEntries(
      Object.keys(normalized)
        .sort()
        .map(key => [key, normalized[key]]),
    );
  } finally {
    ancestors.delete(filter);
  }
}

interface IReadTraversal {
  authoredAggregateModels: IAnyModels | undefined;
  schema: TablesRelationalConfig;
  ancestors: Set<object>;
  relatedModels: Set<string>;
}

function normalizeWhere(props: {
  traversal: IReadTraversal;
  table: TableRelationalConfig;
  where: unknown;
}): Record<string, unknown> {
  const { traversal, table, where } = props;
  const { schema, ancestors, relatedModels } = traversal;
  const fields = getColumns(table.table);
  const filter = readRecord(where);
  if (ancestors.has(filter)) throw new Error('Read filters must not be cyclic');
  ancestors.add(filter);
  try {
    const normalized: Record<string, unknown> = {};
    mapValues(filter, (value, key) => {
      if (
        key === 'RAW' ||
        (!['NOT', 'AND', 'OR'].includes(key) &&
          !Object.hasOwn(fields, key) &&
          !Object.hasOwn(table.relations, key))
      ) {
        throw new Error(`Unknown read filter ${table.name}.${key}`);
      }
      if (value === undefined) return;
      if (key === 'NOT') {
        normalized[key] = normalizeWhere({
          traversal,
          table,
          where: value,
        });
      } else if (key === 'AND' || key === 'OR') {
        if (!Array.isArray(value)) {
          throw new Error(`Read filter ${key} must be an array`);
        }
        normalized[key] = value.map(item =>
          normalizeWhere({
            traversal,
            table,
            where: item,
          }),
        );
      } else if (Object.hasOwn(fields, key)) {
        if (key === 'id' && traversal.authoredAggregateModels) {
          assertSelectionIdFilter(
            aggregateSourceModel(traversal.authoredAggregateModels, table.name),
            value,
          );
        }
        normalized[key] = normalizeFieldFilter(value, ancestors);
      } else if (Object.hasOwn(table.relations, key)) {
        const relation = table.relations[key]!;
        const relatedTable = schema[relation.targetTableName];
        if (relatedTable === undefined) {
          throw new Error(`Read relation ${table.name}.${key} has no model`);
        }
        relatedModels.add(relation.targetTableName);
        normalized[key] =
          typeof value === 'boolean'
            ? value
            : normalizeWhere({
                traversal,
                table: relatedTable,
                where: value,
              });
      } else {
        throw new Error(`Unknown read filter ${table.name}.${key}`);
      }
    });
    return Object.fromEntries(
      Object.keys(normalized)
        .sort()
        .map(key => [key, normalized[key]]),
    );
  } finally {
    ancestors.delete(filter);
  }
}

function normalizeConfig(props: {
  traversal: IReadTraversal;
  table: TableRelationalConfig;
  config: unknown;
}): Record<string, unknown> {
  const { traversal, table, config } = props;
  const { schema, ancestors, relatedModels } = traversal;
  if (config === true) return {};
  const record = readRecord(config);
  if (ancestors.has(record)) throw new Error('Read options must not be cyclic');
  ancestors.add(record);
  try {
    const fields = getColumns(table.table);
    const normalized: Record<string, unknown> = {};
    mapValues(record, (value, key) => {
      if (
        !['columns', 'with', 'where', 'orderBy', 'limit', 'offset'].includes(
          key,
        )
      ) {
        throw new Error(`Unsupported read option ${key}`);
      }
      if (value === undefined) return;
      if (key === 'columns') {
        const columns: Record<string, boolean> = {};
        mapValues(readRecord(value), (included, field) => {
          if (!Object.hasOwn(fields, field)) {
            throw new Error(`Invalid read column ${table.name}.${field}`);
          }
          if (included === undefined) return;
          if (typeof included !== 'boolean') {
            throw new Error(`Invalid read column ${table.name}.${field}`);
          }
          columns[field] = included;
        });
        normalized[key] = Object.fromEntries(
          Object.keys(columns)
            .sort()
            .map(field => [field, columns[field]]),
        );
      } else if (key === 'with') {
        const relations: Record<string, unknown> = {};
        mapValues(readRecord(value), (selection, relationName) => {
          if (!Object.hasOwn(table.relations, relationName)) {
            throw new Error(
              `Unknown read relation ${table.name}.${relationName}`,
            );
          }
          if (selection === undefined || selection === false) return;
          const relation = table.relations[relationName]!;
          const relatedTable = schema[relation.targetTableName];
          if (relatedTable === undefined) {
            throw new Error(
              `Read relation ${table.name}.${relationName} has no model`,
            );
          }
          relatedModels.add(relation.targetTableName);
          relations[relationName] =
            typeof selection === 'boolean'
              ? selection
              : normalizeConfig({
                  traversal,
                  table: relatedTable,
                  config: selection,
                });
        });
        normalized[key] = Object.fromEntries(
          Object.keys(relations)
            .sort()
            .map(relation => [relation, relations[relation]]),
        );
      } else if (key === 'where') {
        normalized[key] = normalizeWhere({
          traversal,
          table,
          where: value,
        });
      } else if (key === 'orderBy') {
        const order: Record<string, 'asc' | 'desc'> = {};
        mapValues(readRecord(value), (direction, field) => {
          if (!Object.hasOwn(fields, field)) {
            throw new Error(`Invalid read order ${table.name}.${field}`);
          }
          if (direction === undefined) return;
          if (direction !== 'asc' && direction !== 'desc') {
            throw new Error(`Invalid read order ${table.name}.${field}`);
          }
          order[field] = direction;
        });
        // Order is semantic: retain the caller's priority for multiple fields.
        normalized[key] = order;
      } else if (key === 'limit' || key === 'offset') {
        if (
          typeof value !== 'number' ||
          !Number.isSafeInteger(value) ||
          value < 0
        ) {
          throw new Error(`Read ${key} must be a nonnegative safe integer`);
        }
        normalized[key] = value;
      } else {
        throw new Error(`Unsupported read option ${key}`);
      }
    });
    return Object.fromEntries(
      Object.keys(normalized)
        .sort()
        .map(key => [key, normalized[key]]),
    );
  } finally {
    ancestors.delete(record);
  }
}

function normalizeReadOptions(props: {
  // Only authored filters carry object identity. The portable request already
  // contains the qualified predicate when the VersionRepo compiles it.
  authoredAggregateModels?: IAnyModels | undefined;
  relations: TablesRelationalConfig;
  modelName: string;
  config: unknown;
}) {
  const { authoredAggregateModels, relations, modelName, config } = props;
  if (!Object.hasOwn(relations, modelName)) {
    throw new Error(`Unknown read model ${modelName}`);
  }
  const relatedModels = new Set<string>();
  const options = normalizeConfig({
    traversal: {
      authoredAggregateModels,
      schema: relations,
      relatedModels,
      ancestors: new Set(),
    },
    table: relations[modelName]!,
    config,
  });
  return { options, relatedModels };
}

export function prepareReadRequest(props: {
  aggregateModels?: IAnyModels | undefined;
  models: IAnyModels;
  relations: TablesRelationalConfig;
  modelName: string;
  mode: IReadQuery['mode'];
  config: unknown;
}) {
  const { modelName, mode, models, relations, config, aggregateModels } = props;
  const { options, relatedModels } = normalizeReadOptions({
    authoredAggregateModels: aggregateModels,
    modelName,
    relations,
    config,
  });
  const request: IReadQuery = {
    ...(aggregateSourceModel(aggregateModels, modelName)
      ? { aggregateSource: true }
      : {}),
    modelName,
    mode,
    config: options,
    models: Object.fromEntries(
      Array.from(new Set([modelName, ...relatedModels]), name => [
        name,
        projectModelSpec(models[name]!),
      ]),
    ),
  };
  return { request, relatedModels };
}

/** SQLite requires LIMIT before OFFSET. A negative LIMIT preserves unbounded reads. */
export function sqliteReadConfig(
  config: DBQueryConfig<'many'>,
  binding?: { schema: TablesRelationalConfig; table: TableRelationalConfig },
): DBQueryConfig<'many'> {
  const sqliteConfig = { ...config };
  if (config.offset !== undefined && config.limit === undefined) {
    sqliteConfig.limit = -1;
  }
  // Drizzle uses table insertion order for whole rows and exclusions. Portable
  // declarations compare by field name, so use the same positional layout on
  // every compatible release. An explicit empty columns object selects none.
  const columns = config.columns;
  if (
    binding &&
    (columns === undefined ||
      (Object.values(columns).includes(false) &&
        !Object.values(columns).includes(true)))
  ) {
    sqliteConfig.columns = Object.fromEntries(
      Object.keys(getColumns(binding.table.table))
        .sort()
        .filter(name => columns?.[name] !== false)
        .map(name => [name, true]),
    );
  }
  if (config.with !== undefined) {
    sqliteConfig.with = mapValues(config.with, (relation, name) => {
      if (binding && relation) {
        return sqliteReadConfig(relation === true ? {} : relation, {
          schema: binding.schema,
          table:
            binding.schema[binding.table.relations[name]!.targetTableName]!,
        });
      }
      return typeof relation === 'object'
        ? sqliteReadConfig(relation)
        : relation;
    });
  }
  return sqliteConfig;
}

function readLayout(
  selection: BuildRelationalQueryResult['selection'],
): Schema.Json[] {
  return selection.map(field => ({
    key: field.key,
    isArray: field.isArray ?? false,
    isOptional: field.isOptional ?? false,
    arrayDimensions: field.arrayDimensions ?? 0,
    selection: field.selection === undefined ? [] : readLayout(field.selection),
  }));
}

/**
 * The SDK and the executing VersionRepo compile the same declarative selection
 * independently. Only the owner resolves physical tables.
 *
 * 1. Match the supplied model definitions.
 * 2. Resolve the referenced tables.
 * 3. Compile SQL and its positional layout.
 */
export function compileReadQuery(
  props: IModelDeclarations & {
    query: IReadQuery;
    physicalTableNames?: Readonly<Record<string, string>>;
  },
) {
  const { query: read, physicalTableNames } = props;
  const sources = resolveModels(props);
  const { models, aggregateModels } = sources;

  // 1 — A name alone cannot prove the caller and owner agree on the stored fields
  // and codecs.
  if (read.mode !== 'first' && read.mode !== 'many') {
    throw new Error('Unsupported model read mode');
  }
  if (
    (read.aggregateSource === true) !==
    Boolean(aggregateSourceModel(aggregateModels, read.modelName))
  ) {
    throw new Error(
      `Read model ${read.modelName} does not match the owner Aggregate source`,
    );
  }
  mapValues(read.models, (declaration, key) => {
    if (
      !Object.hasOwn(models, key) ||
      !isEqual(declaration, projectModelSpec(models[key]!))
    ) {
      throw new Error(`Read model ${key} does not match the owner model`);
    }
  });

  // 2 — Walk the owner's relations and require exactly the models reached by the
  // normalized options. Internal tables have no entry here.
  const { relations } = makeDbConfig({
    tables: mapValues(models, model => resourceTable(sources, model)),
    ...(physicalTableNames === undefined ? {} : { physicalTableNames }),
  });
  const { options, relatedModels } = normalizeReadOptions({
    relations,
    modelName: read.modelName,
    config: read.config,
  });
  const referencedModels = new Set([read.modelName, ...relatedModels]);
  if (!isEqual(referencedModels, new Set(Object.keys(read.models)))) {
    throw new Error('Read must declare exactly the referenced owner models');
  }

  // 3 — The caller checks the compiler version and nested field order before its
  // own mapper interprets the returned arrays.
  const table = relations[read.modelName]!;
  const dialect = new SQLiteDialect({ codecs: durableSQLiteCodecs });
  const compiled = dialect.buildRelationalQuery({
    schema: relations,
    table: table.table,
    tableConfig: table,
    queryConfig: sqliteReadConfig(options, { schema: relations, table }),
    mode: read.mode,
    jsonb: sql`json`,
  });
  return {
    builtQuery: dialect.sqlToQuery(compiled.sql),
    compilerVersion: npmVersion,
    layout: readLayout(compiled.selection),
    selection: compiled.selection,
  };
}
