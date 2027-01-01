import { makeEffectSchema } from '@zerospin/shapes';
import {
  fillPlaceholders,
  getColumns,
  is,
  Param,
  Placeholder,
  sql,
  SQL,
  Table,
  type Column,
  type Query,
  type SQLChunk,
} from 'drizzle-orm';
import { durableSQLiteCodecs } from 'drizzle-orm/durable-sqlite/codecs';
import { NoopLogger } from 'drizzle-orm/logger';
import type {
  TableRelationalConfig,
  TablesRelationalConfig,
} from 'drizzle-orm/relations';
import { SQLiteAsyncPreparedQuery } from 'drizzle-orm/sqlite-core/async/session';
import { SQLiteDialect } from 'drizzle-orm/sqlite-core/dialect';
import type { SQLiteDBQueryConfigRoot } from 'drizzle-orm/sqlite-core/query-builders/query';
import * as Schema from 'effect/Schema';
import { isPlainObject, mapValues } from 'es-toolkit';

import { readRecorded } from '../../actor/Unrecorded.ts';
import type {
  IContractReadOptions,
  IContractReadResult,
  IExactContractReadOptions,
} from '../../contracts/make/makeContractReadDb.ts';
import { makeResourceDbConfig } from '../../drizzle/make/makeDbConfig/makeDbConfig.ts';
import type { IDb, IDbConfig, IResourceDbConfig } from '../../drizzle/types.ts';
import {
  captureSelectionDefinition,
  trustedIdentityEncoder,
} from '../captureSelectionDefinition.ts';
import { assertSelectionQueryModels } from '../makeSelection.ts';
import {
  aggregateSelectionResult,
  type IReadRow,
} from '../reads/aggregateSelectionResult.ts';
import {
  compileReadQuery,
  prepareReadRequest,
  sqliteReadConfig,
} from '../reads/compileReadQuery.ts';
import type { SelectionDefinitionSchema } from '../SelectionDefinitionSchema.ts';
import {
  aggregateSourceModel,
  assertSelectionIdFilter,
  resolveModels,
  type IModelDeclarations,
  type IModelSources,
  type ISubscriptionSources,
  type IVisibleModels,
} from '../selectionModels.ts';
import type { ISelectionQuery } from '../SelectionQuerySchema.ts';
import type { IAnyModels, IInferEncodedResource, IModel } from '../types.ts';

const dialect = new SQLiteDialect({ codecs: durableSQLiteCodecs });
const queryDb = Symbol.for('@zerospin/core/ReadDescription.queryDb');
declare const resultType: unique symbol;
declare const portable: unique symbol;

/** An inert description. The executor supplies storage and decodes the result. */
class ReadDescription<
  RESULT = unknown,
  MODEL extends IModel = IModel,
  MODE extends 'many' | 'first' = 'many' | 'first',
  PORTABLE extends boolean = true,
> {
  declare readonly [portable]: PORTABLE;
  declare readonly [resultType]: RESULT;
  readonly [queryDb]: IAnyQueryDbVersion;

  constructor(
    db: IAnyQueryDbVersion,
    readonly model: MODEL,
    readonly mode: MODE,
    readonly options: object,
  ) {
    if (db.models[model.modelName] !== model) {
      throw new Error(
        `Read must use the exact declared model for ${model.modelName}`,
      );
    }
    if (!isPlainObject(options)) {
      throw new Error('Read options must be a plain object');
    }
    if (
      aggregateSourceModel(db.aggregateModels, model.modelName) &&
      'where' in options
    ) {
      validateSelectionFields(db, db.config.relations[model.modelName]!, {
        where: options.where,
      });
    }
    this.options = Object.freeze({ ...options });
    this[queryDb] = db;
    Object.freeze(this);
  }
}

export type { ReadDescription };

/** Infer the decoded rows from the same model, cardinality and options used to compile the read. */
export function describeModelRead<
  M extends IAnyModels,
  MODEL extends M[keyof M],
  MODE extends 'many' | 'first',
  const Q extends Record<string, unknown>,
>(
  db: IAnyQueryDbVersion & { models: M },
  model: MODEL,
  mode: MODE,
  options?: Q,
) {
  type IRow = IContractReadResult<M, IModelName<M, MODEL>, Q>;
  return new ReadDescription<
    MODE extends 'many' ? IRow[] : IRow | undefined,
    MODEL,
    MODE
  >(db, model, mode, options === undefined ? {} : options);
}

export type IProjectionDescription<
  MODEL extends IModel = IModel,
  PORTABLE extends boolean = boolean,
> = ReadDescription<
  IReadRow<MODEL, MODEL['table']['codec']['Type']>[],
  MODEL,
  'many',
  PORTABLE
>;

export function isProjectionDescription(
  value: unknown,
): value is IProjectionDescription {
  return (
    value instanceof ReadDescription &&
    value.mode === 'many' &&
    Object.keys(value.options).every(key =>
      ['where', 'orderBy', 'limit', 'offset'].includes(key),
    )
  );
}

type ISelectionFilters = {
  ids: { name: string; filter: unknown }[];
  joinedModels: Set<string>;
};

function validateSelectionFields(
  db: IAnyQueryDbVersion,
  table: TableRelationalConfig,
  config: true | { where?: unknown; orderBy?: unknown },
  filters?: ISelectionFilters,
): void {
  if (config === true) return;
  const fields = getColumns(table.table);
  if (typeof config.orderBy === 'object' && config.orderBy !== null) {
    const orderBy = Schema.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.Unknown),
    )(config.orderBy);
    mapValues(orderBy, (_direction, field) => {
      if (!Object.hasOwn(fields, field)) {
        throw new Error(`Invalid selection order ${table.name}.${field}`);
      }
    });
  }
  if (config.where === undefined) return;
  const where = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Unknown),
  )(config.where);
  mapValues(where, (value, field) => {
    if (field === 'id') {
      filters?.ids.push({ name: table.name, filter: value });
      assertSelectionIdFilter(
        aggregateSourceModel(db.aggregateModels, table.name),
        value,
      );
    }
    if (field === 'RAW' || Object.hasOwn(fields, field)) return;
    if (field === 'AND' || field === 'OR' || field === 'NOT') {
      for (const branch of Array.isArray(value) ? value : [value]) {
        validateSelectionFields(db, table, { where: branch }, filters);
      }
      return;
    }
    const relation = table.relations[field];
    const relatedTable =
      relation && db.config.relations[relation.targetTableName];
    if (relatedTable === undefined) {
      throw new Error(`Unknown selection filter ${table.name}.${field}`);
    }
    filters?.joinedModels.add(table.name).add(relatedTable.name);
    if (typeof value === 'object' && value !== null) {
      validateSelectionFields(db, relatedTable, { where: value }, filters);
    }
  });
}

/** Evaluate authored SQL callbacks once, using Drizzle's actual table aliases. */
function snapshotSelectionCallbacks(props: {
  config: unknown;
  schema: TablesRelationalConfig;
  table: TableRelationalConfig;
}) {
  const aliases = new Map<Table, { table: Table; scope: readonly string[] }>();
  const ancestors = new Set<object>();
  function snapshot(
    value: unknown,
    table: TableRelationalConfig,
    scope: readonly string[],
  ): unknown {
    if (typeof value !== 'object' || value === null) return value;
    if (ancestors.has(value)) {
      throw new Error(
        'Selection definitions require serializable, acyclic options',
      );
    }
    if (is(value, Param)) {
      if (is(value.value, Placeholder)) {
        return new Param(value.value, value.encoder, value.codec);
      }
      let called = false;
      let encoded: unknown;
      const originalEncoder = value.encoder;
      const encoder = new Proxy(
        { mapToDriverValue: originalEncoder.mapToDriverValue },
        {
          get(_target, key) {
            if (key !== 'mapToDriverValue') {
              return Reflect.get(originalEncoder, key, originalEncoder);
            }
            return (input: unknown) => {
              if (!called) {
                const result = originalEncoder.mapToDriverValue(input);
                encoded = is(result, SQL)
                  ? snapshot(result, table, scope)
                  : result;
                called = true;
              }
              return encoded;
            };
          },
          getPrototypeOf() {
            return Object.getPrototypeOf(originalEncoder);
          },
        },
      );
      return new Param(
        is(value.value, SQL)
          ? snapshot(value.value, table, scope)
          : value.value,
        encoder,
        value.codec,
      );
    }
    if (is(value, SQL)) {
      ancestors.add(value);
      try {
        const chunks = value.queryChunks.map(
          chunk => snapshot(chunk, table, scope) as SQLChunk,
        );
        return Object.assign(new SQL(chunks), value, { queryChunks: chunks });
      } finally {
        ancestors.delete(value);
      }
    }
    if (is(value, SQL.Aliased)) {
      const expression = snapshot(value.sql, table, scope);
      if (!is(expression, SQL)) {
        throw new Error('Invalid aliased selection expression');
      }
      return Object.assign(
        new SQL.Aliased(expression, value.fieldAlias),
        value,
        { sql: expression },
      );
    }
    if (
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      return value;
    }
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map(item => snapshot(item, table, scope));
      }
      const record = Schema.decodeUnknownSync(
        Schema.Record(Schema.String, Schema.Unknown),
      )(value);
      return mapValues(record, (item, key) => {
        const relation = table.relations[key];
        const child =
          relation === undefined
            ? table
            : props.schema[relation.targetTableName];
        const childScope = relation === undefined ? scope : [...scope, key];
        if (child === undefined) {
          throw new Error(`Unknown selection relation ${key}`);
        }
        if (
          typeof item === 'function' &&
          (key === 'RAW' || key === 'orderBy')
        ) {
          let called = false;
          let result: unknown;
          return (...args: unknown[]) => {
            if (!called) {
              if (is(args[0], Table) && is(table.table, Table)) {
                if (!aliases.has(args[0])) {
                  aliases.set(args[0], { table: table.table, scope });
                }
              }
              result = snapshot(
                Reflect.apply(item, undefined, args),
                table,
                scope,
              );
              called = true;
            }
            return result;
          };
        }
        return snapshot(item, child, childScope);
      });
    } finally {
      ancestors.delete(value);
    }
  }
  return { config: snapshot(props.config, props.table, []), aliases };
}

type ISelectionIdentitySchema = Schema.Struct<
  Readonly<Record<string, Schema.Codec<unknown, unknown>>>
>;

function describeSelectionBindings(
  parameters: readonly unknown[],
  identity?: ISelectionIdentitySchema,
): ISelectionQuery['bindings'] {
  return parameters.map(parameter => {
    const placeholder = is(parameter, Placeholder)
      ? parameter
      : is(parameter, Param) && is(parameter.value, Placeholder)
        ? parameter.value
        : undefined;
    if (placeholder !== undefined) {
      if (
        identity === undefined ||
        !Object.hasOwn(identity.fields, placeholder['name'])
      ) {
        throw new Error(
          `Selection parameter ${placeholder['name']} is not a declared selection field`,
        );
      }
      return { type: 'identity', name: placeholder['name'] };
    }
    if (
      parameter === null ||
      typeof parameter === 'string' ||
      (typeof parameter === 'number' && Number.isFinite(parameter))
    ) {
      return { type: 'literal', value: parameter };
    }
    if (parameter instanceof Uint8Array) {
      return { type: 'bytes', value: [...parameter] };
    }
    if (typeof parameter === 'bigint') {
      return { type: 'bigint', value: String(parameter) };
    }
    throw new Error('Unsupported selection SQL parameter');
  });
}

export function prepareReadQuery<RESULT>(description: ReadDescription<RESULT>) {
  const { models, config, aggregateModels, serviceModels } =
    description[queryDb];
  const { request, relatedModels } = prepareReadRequest({
    models,
    aggregateModels,
    relations: config.relations,
    modelName: description.model.modelName,
    mode: description.mode,
    config: description.options,
  });
  const compiled = compileReadQuery({
    models,
    aggregateModels,
    serviceModels,
    query: request,
  });
  const mapper = dialect.mapperGenerators.relationalRows({
    isFirst: description.mode === 'first',
    parseJson: true,
    parseJsonIfString: false,
    rootJsonMappers: false,
    selection: compiled.selection,
    arrayModeRoot: true,
  });
  return {
    request,
    relatedModels,
    builtQuery: compiled.builtQuery,
    compilerVersion: compiled.compilerVersion,
    layout: compiled.layout,
    mapRows(rows: unknown[][]): RESULT {
      const unavailable = (): never => {
        throw new Error('Read result mapping cannot execute a database query');
      };
      return new SQLiteAsyncPreparedQuery<{
        type: 'sync';
        run: never;
        all: RESULT;
        get: never;
        values: never;
        execute: RESULT;
      }>(
        'sync',
        'all',
        {
          all: () => rows,
          run: unavailable,
          get: unavailable,
        },
        compiled.builtQuery,
        mapper
          ? values =>
              aggregateSelectionResult(
                aggregateSourceModel(
                  aggregateModels,
                  description.model.modelName,
                ),
                mapper(values),
                'columns' in description.options,
              )
          : mapper,
        'arrays',
        new NoopLogger(),
        undefined,
      ).all();
    },
  };
}

function projectionTable(
  description: IProjectionDescription,
  db: IAnyQueryDbVersion,
  key: string,
  filters: ISelectionFilters,
) {
  if (
    !isProjectionDescription(description) ||
    description[queryDb] !== db ||
    description.model !== db.models[key]
  ) {
    throw new Error(
      `Selection ${key} must query its query database model as complete model rows`,
    );
  }
  const table = db.config.relations[key]!;
  validateSelectionFields(db, table, description.options, filters);
  return table;
}

/** Identity placeholders are bound only within their declaring Actor. */
export function captureProjectionSource(
  description: IProjectionDescription,
  db = description[queryDb],
  key = description.model.modelName,
  identity?: ISelectionIdentitySchema,
) {
  const model = description.model;
  // An Actor can be authored before the consuming release is known. Retain
  // the captured predicates across upgrades, independent of later option edits.
  const filters: ISelectionFilters = { ids: [], joinedModels: new Set() };
  const table = projectionTable(description, db, key, filters);
  const snapshot = snapshotSelectionCallbacks({
    config: description.options,
    schema: db.config.relations,
    table,
  });
  const query = dialect.buildRelationalQuery({
    schema: db.config.relations,
    table: table.table,
    tableConfig: table,
    queryConfig: sqliteReadConfig(
      snapshot.config as typeof description.options,
    ),
    mode: 'many',
    jsonb: sql`json`,
  });
  const builtQuery = dialect.sqlToQuery(query.sql);
  const selectionDefinition = captureSelectionDefinition({
    config: snapshot.config,
    table,
    relations: db.config.relations,
    schema: db.config.schema,
    identityEncoders: queryDbEncoders.get(db)!,
    tableAliases: snapshot.aliases,
    identityFields: identity === undefined ? [] : Object.keys(identity.fields),
  });
  const bindings = describeSelectionBindings(builtQuery.params, identity);
  const compiled: Query = {
    ...builtQuery,
    params: builtQuery.params.map(value => {
      if (is(value, Placeholder)) {
        return new Placeholder(value['name']);
      }
      if (is(value, Param) && is(value.value, Placeholder)) {
        const trusted = trustedIdentityEncoder({
          encoder: value.encoder,
          encoders: queryDbEncoders.get(db)!,
        });
        const originalEncoder = value.encoder;
        const encoder = new Proxy(
          { mapToDriverValue: trusted },
          {
            get(_target, key) {
              if (key === 'mapToDriverValue') {
                return (input: unknown) => trusted.call(originalEncoder, input);
              }
              return Reflect.get(originalEncoder, key, originalEncoder);
            },
            getPrototypeOf() {
              return Object.getPrototypeOf(originalEncoder);
            },
          },
        );
        return new Param(
          new Placeholder(value.value['name']),
          encoder,
          value.codec,
        );
      }
      return value instanceof Uint8Array ? new Uint8Array(value) : value;
    }),
  };
  // Selection predicates use the query columns. Publication reads the stored
  // columns so two equivalent JSON spellings never become a spurious delta.
  const columns: Record<string, Column> = getColumns(model.drizzleSchema);
  const readStored = Schema.decodeUnknownSync(
    Schema.toEncoded(makeEffectSchema(model.propertiesShape)),
  );
  const mapper = dialect.mapperGenerators.relationalRows({
    isFirst: false,
    parseJson: true,
    parseJsonIfString: false,
    rootJsonMappers: false,
    selection: query.selection.map(field => {
      if (field.fieldType !== 'Column') {
        throw new Error('Actor selections must return model columns');
      }
      return { ...field, field: columns[field.key]! };
    }),
    arrayModeRoot: true,
  });
  const definition: ISelectionQuery = { sql: compiled.sql, bindings };
  const bind = (identity: Readonly<Record<string, unknown>>): Query => {
    for (const binding of bindings) {
      if (
        binding.type === 'identity' &&
        typeof readRecorded(identity[binding.name]) !== 'string'
      ) {
        throw new Error(`Missing selection parameter ${binding.name}`);
      }
    }
    return {
      ...compiled,
      params: fillPlaceholders(compiled.params, { ...identity }),
    };
  };
  return {
    model,
    models: db.models,
    definition: selectionDefinition,
    query: definition,
    joinedModels: Object.freeze([...filters.joinedModels]),
    validateIdFilters(aggregateModels: IAnyModels) {
      for (const { name, filter } of filters.ids) {
        assertSelectionIdFilter(
          aggregateSourceModel(aggregateModels, name),
          filter,
        );
      }
    },
    bind,
    all(db: Pick<IDb, '_'>, identity: Readonly<Record<string, string>>) {
      const rows = db._.session
        .prepareQuery(bind(identity), 'arrays', false, 'all', mapper)
        .all();
      return Schema.decodeUnknownSync(
        Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      )(rows).map(row =>
        readStored({
          ...row,
          modelName: model.modelName,
          version: model.version,
        }),
      );
    },
  };
}

export type IAnyQueryDbVersion = IModelSources &
  Readonly<{
    models: IAnyModels;
    config: IDbConfig;
  }>;

type IProjectionOptions<
  M extends IAnyModels,
  K extends keyof M & string,
  R extends TablesRelationalConfig = IResourceDbConfig<
    M,
    Record<never, never>,
    true
  >['relations'],
> = Pick<
  SQLiteDBQueryConfigRoot<'many', R, R[K]>,
  'where' | 'orderBy' | 'limit' | 'offset'
> & {
  columns?: never;
  with?: never;
  extras?: never;
};

type IModelName<
  M extends IAnyModels,
  MODEL extends IModel,
> = MODEL['modelName'] & keyof M & string;
type IReadShapeOptions<Q> = Q extends unknown
  ? Extract<'columns' | 'with', keyof Q>
  : never;
type IPortableOptions<
  M extends IAnyModels,
  MODEL extends M[keyof M],
  Q,
> = IContractReadOptions<M, IModelName<M, MODEL>> &
  IExactContractReadOptions<M, IModelName<M, MODEL>, Q>;

type IFindRead<M extends IAnyModels, MODE extends 'first' | 'many'> = <
  MODEL extends M[keyof M],
  const Q extends Record<string, unknown> = {},
>(
  model: MODEL,
  // Infer the literal first. Contextually intersecting recursive field filters
  // while inferring a nested AND/OR array expands a combinatorial union.
  options?: Q &
    (NoInfer<Q> extends IPortableOptions<M, MODEL, Q>
      ? unknown
      : IPortableOptions<M, MODEL, Q>),
) => [IReadShapeOptions<Q>] extends [never]
  ? MODE extends 'many'
    ? IProjectionDescription<M[IModelName<M, MODEL>], true>
    : ReadDescription<
        | IReadRow<M[IModelName<M, MODEL>], MODEL['table']['codec']['Type']>
        | undefined
      >
  : ReadDescription<
      MODE extends 'many'
        ? IContractReadResult<M, IModelName<M, MODEL>, Q>[]
        : IContractReadResult<M, IModelName<M, MODEL>, Q> | undefined
    >;

export type IQueryDbVersion<M extends IAnyModels = IAnyModels> = IModelSources &
  Readonly<{
    findMany: (<
      MODEL extends M[keyof M],
      const Q extends IProjectionOptions<M, IModelName<M, NoInfer<MODEL>>> = {},
    >(
      model: MODEL,
      options?: Q &
        IProjectionOptions<M, IModelName<M, NoInfer<MODEL>>> &
        Record<
          Exclude<keyof Q, keyof IProjectionOptions<M, IModelName<M, MODEL>>>,
          never
        >,
    ) => IProjectionDescription<
      M[IModelName<M, MODEL>],
      Q extends IPortableOptions<M, MODEL, Q> ? true : false
    >) &
      IFindRead<M, 'many'>;
    findFirst: IFindRead<M, 'first'>;
    models: M;
    config: IResourceDbConfig<M, Record<never, never>, true>;
  }>;

export const QueryDbSchema = Schema.declare(
  (value: unknown): value is IAnyQueryDbVersion =>
    typeof value === 'object' && value !== null && queryDbEncoders.has(value),
);
const queryDbEncoders = new WeakMap<
  object,
  ReadonlyMap<Column, Column['mapToDriverValue']>
>();

export function makeQueryDbVersion<
  const M extends IAnyModels,
  const SOURCES extends ISubscriptionSources = {},
>(props: {
  readonly models: M;
  readonly subscriptions?: SOURCES;
  readonly aggregateModels?: never;
  readonly serviceModels?: never;
}): IQueryDbVersion<IVisibleModels<M, SOURCES>>;
export function makeQueryDbVersion(props: IModelDeclarations): unknown {
  const { models, subscriptions } = props;
  return makeResolvedQueryDb(resolveModels({ models, subscriptions }));
}

function makeResolvedQueryDb(props: IModelSources & { models: IAnyModels }) {
  const { models: declaredModels, aggregateModels, serviceModels } = props;
  const models = Object.isFrozen(declaredModels)
    ? declaredModels
    : Object.freeze({ ...declaredModels });
  // An Actor can query a child without including the parent in its query graph.
  const config = makeResourceDbConfig({
    models,
    aggregateModels,
    serviceModels,
    projected: true,
  });
  const encoders = new Map<Column, Column['mapToDriverValue']>();
  const captureEncoders = (table: unknown) => {
    if (is(table, Table)) {
      for (const column of Object.values(getColumns(table))) {
        encoders.set(column, column.mapToDriverValue);
      }
    }
  };
  mapValues(config.schema, captureEncoders);
  mapValues(config.relations, relation => captureEncoders(relation.table));
  const db = {
    models,
    aggregateModels,
    serviceModels,
    config,
    findMany(model: IModel, options: SQLiteDBQueryConfigRoot<'many'> = {}) {
      return describeModelRead(db, model, 'many', options);
    },
    findFirst(model: IModel, options: SQLiteDBQueryConfigRoot<'one'> = {}) {
      return describeModelRead(db, model, 'first', options);
    },
  };
  queryDbEncoders.set(db, encoders);
  return db;
}

export type IQuerySelections = Readonly<Record<string, IProjectionDescription>>;
export type ICapturedSelections<
  MODELS extends IAnyModels,
  SELECTIONS extends IQuerySelections,
  IDENTITY = Readonly<Record<string, string>>,
> = {
  readonly [K in keyof SELECTIONS]: ISelection<
    K extends keyof MODELS ? MODELS[K] : IModel,
    IDENTITY
  >;
};
export type ISelection<
  MODEL extends IModel = IModel,
  IDENTITY = Readonly<Record<string, string>>,
> = {
  readonly model: MODEL;
  readonly models: IAnyModels;
  readonly definition: typeof SelectionDefinitionSchema.Type;
  readonly query: ISelectionQuery;
  readonly joinedModels: readonly string[];
  validateIdFilters(aggregateModels: IAnyModels): void;
  bind(identity: Readonly<Record<string, unknown>>): Query;
  all(db: Pick<IDb, '_'>, identity: IDENTITY): IInferEncodedResource<MODEL>[];
};
export type IValidQuerySelections<
  MODELS extends IAnyModels,
  SELECTIONS extends IQuerySelections,
> = {
  [K in keyof SELECTIONS]: K extends keyof MODELS
    ? SELECTIONS[K]['model'] extends MODELS[K]
      ? unknown
      : never
    : never;
};

/** Capture literal query parameters; identity placeholders are legal only for application actor selections. */
export function captureSelections<
  DB extends IAnyQueryDbVersion,
  SELECTIONS extends IQuerySelections,
  S extends ISelectionIdentitySchema | undefined = undefined,
>(
  db: DB,
  selections: SELECTIONS,
  identity?: S,
  inherited?: {
    selections: IQuerySelections;
    capturedSelections: Readonly<Record<string, ISelection>>;
  },
) {
  const declaredSelections: IQuerySelections = selections;
  const captured = mapValues(declaredSelections, (query, key) => {
    if (!isProjectionDescription(query) || db.models[key] === undefined) {
      throw new Error(`Invalid query selection ${key}`);
    }
    // Inheritance denotes the already captured declaration, not live options.
    const previous = inherited?.capturedSelections[key];
    if (previous !== undefined && inherited?.selections[key] === query) {
      assertSelectionQueryModels({ selection: previous, models: db.models });
      return previous;
    }
    return captureProjectionSource(query, db, key, identity);
  });
  return Schema.decodeUnknownSync(
    Schema.declare<
      ICapturedSelections<
        DB['models'],
        SELECTIONS,
        S extends ISelectionIdentitySchema
          ? S['Type']
          : Readonly<Record<never, never>>
      >
    >(
      (
        value,
      ): value is ICapturedSelections<
        DB['models'],
        SELECTIONS,
        S extends ISelectionIdentitySchema
          ? S['Type']
          : Readonly<Record<never, never>>
      > => value === captured,
    ),
  )(captured);
}
