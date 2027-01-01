import { makeZerospinError } from '@zerospin/error';
import { isAttributeDescriptor, PrimitiveKind } from '@zerospin/shapes';
import type { BuildQueryResult, DBQueryConfig } from 'drizzle-orm/relations';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import {
  readStoredRows,
  recordStoredReadFailure,
} from '../../drizzle/fenceTransaction.ts';
import type { IDb, IProjectedRelations } from '../../drizzle/types.ts';
import {
  aggregateSelectionResult,
  type IReadRow,
} from '../../models/reads/aggregateSelectionResult.ts';
import type { IPredicateDependencies } from '../../models/reads/predicateDependencies.ts';
import {
  aggregateSourceModel,
  assertSelectionIdFilter,
  isSubscribed,
  type IModelSources,
  type subscriptionSource,
} from '../../models/selectionModels.ts';
import type { IAnyModels } from '../../models/types.ts';
import {
  matchesReadModel,
  type IReadModel,
  type IReadModels,
} from '../readProjection.ts';
import { RowNotFound } from '../RowNotFound.ts';

type IScopedRelation<
  M extends IReadModels,
  K extends keyof M & string,
  N extends keyof IProjectedRelations<M>[K]['relations'],
> = IProjectedRelations<M>[K]['relations'][N] extends {
  targetTableName: infer T;
}
  ? T & keyof M & string
  : never;
type IFieldFilter<V> =
  | Extract<V, string | number | bigint | boolean | null>
  | ({
      [OP in 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte']?: V;
    } & {
      in?: V[];
      notIn?: V[];
      like?: string;
      notLike?: string;
      isNull?: true;
      isNotNull?: true;
      NOT?: IFieldFilter<V>;
      AND?: IFieldFilter<V>[];
      OR?: IFieldFilter<V>[];
    });
type IObjectWhere<M extends IReadModels, K extends keyof M & string> = {
  [F in keyof M[K]['table']['codec']['Type']]?: IFieldFilter<
    M[K]['table']['codec']['Type'][F]
  >;
} & {
  RAW?: never;
  AND?: IObjectWhere<M, K>[];
  OR?: IObjectWhere<M, K>[];
  NOT?: IObjectWhere<M, K>;
} & {
  [N in keyof IProjectedRelations<M>[K]['relations']]?:
    | boolean
    | IObjectWhere<M, IScopedRelation<M, K, N>>;
};
export type IContractReadOptions<
  M extends IReadModels,
  K extends keyof M & string,
> = Partial<
  Omit<
    DBQueryConfig<'many', IProjectedRelations<M>, IProjectedRelations<M>[K]>,
    'where' | 'with' | 'extras' | 'orderBy' | 'limit' | 'offset'
  >
> & {
  limit?: number;
  offset?: number;
  extras?: never;
  where?: IObjectWhere<M, K>;
  orderBy?: Exclude<
    DBQueryConfig<
      'many',
      IProjectedRelations<M>,
      IProjectedRelations<M>[K]
    >['orderBy'],
    (...args: never[]) => unknown
  >;
  with?: keyof IProjectedRelations<M>[K]['relations'] extends never
    ? never
    : {
        [N in keyof IProjectedRelations<M>[K]['relations']]?:
          | boolean
          | IContractReadOptions<M, IScopedRelation<M, K, N>>;
      };
};
type IExactFieldFilter<Q> = Q extends object
  ? {
      [N in keyof Q]: N extends 'AND' | 'OR'
        ? Q[N] extends readonly (infer B)[]
          ? IExactFieldFilter<B>[]
          : never
        : N extends 'NOT'
          ? IExactFieldFilter<Q[N]>
          : N extends keyof Extract<IFieldFilter<never>, object>
            ? Q[N]
            : never;
    }
  : Q;
type IExactWhere<M extends IReadModels, K extends keyof M & string, Q> = {
  [N in keyof Q]: N extends keyof IObjectWhere<M, K>
    ? N extends 'AND' | 'OR'
      ? Q[N] extends readonly (infer B)[]
        ? IExactWhere<M, K, B>[]
        : Q[N]
      : N extends 'NOT'
        ? IExactWhere<M, K, Q[N]>
        : N extends keyof IProjectedRelations<M>[K]['relations']
          ? Q[N] extends boolean
            ? Q[N]
            : IExactWhere<M, IScopedRelation<M, K, N>, Q[N]>
          : IExactFieldFilter<Q[N]>
    : never;
};
export type IExactContractReadOptions<
  M extends IReadModels,
  K extends keyof M & string,
  Q,
> = {
  [N in keyof Q]: N extends keyof IContractReadOptions<M, K>
    ? N extends 'where'
      ? IExactWhere<M, K, Q[N]>
      : N extends 'with'
        ? {
            [R in keyof Q[N]]: R extends keyof IProjectedRelations<M>[K]['relations']
              ? Q[N][R] extends boolean
                ? Q[N][R]
                : IExactContractReadOptions<
                    M,
                    IScopedRelation<M, K, R>,
                    Q[N][R]
                  >
              : never;
          }
        : N extends 'columns' | 'orderBy'
          ? {
              [F in keyof Q[N]]: F extends keyof M[K]['table']['shape']
                ? Q[N][F]
                : never;
            }
          : Q[N]
    : never;
};
export type IContractReadResult<
  M extends IReadModels,
  K extends keyof M & string,
  Q extends Record<string, unknown>,
> = 'columns' extends keyof Q
  ? BuildQueryResult<IProjectedRelations<M>, IProjectedRelations<M>[K], Q>
  : IReadRow<
      M[K],
      BuildQueryResult<IProjectedRelations<M>, IProjectedRelations<M>[K], Q>
    >;

type IFindResults<ROW> = {
  first: Effect.Effect<ROW | undefined>;
  required: Effect.Effect<ROW, typeof RowNotFound.Type>;
  many: Effect.Effect<ROW[]>;
};

type IFindRows<
  M extends IReadModels,
  MODE extends keyof IFindResults<unknown>,
> = <
  MODEL extends M[keyof M],
  const Q extends IContractReadOptions<
    M,
    MODEL['modelName'] & keyof M & string
  > = {},
>(
  model: MODEL,
  options?: Q &
    IExactContractReadOptions<
      M,
      MODEL['modelName'] & keyof M & string,
      NoInfer<Q>
    >,
) => IFindResults<
  IContractReadResult<M, MODEL['modelName'] & keyof M & string, Q>
>[MODE];

/** Contract and Actor reads are closed over the declared models. */
export interface IContractReadDb<M extends IReadModels = IReadModels> {
  readonly models: {
    readonly [K in keyof M]: Readonly<
      Pick<
        M[K],
        'modelName' | 'table' | (typeof subscriptionSource & keyof M[K])
      >
    >;
  };
  readonly findFirst: IFindRows<this['models'], 'first'>;
  readonly findFirstOrThrow: IFindRows<this['models'], 'required'>;
  readonly findMany: IFindRows<this['models'], 'many'>;
}

type IReadSource = IModelSources & {
  db: object;
  fenceRequiredRows?: boolean;
  aggregateResults: IAnyModels | undefined;
  dependencies?: IPredicateDependencies | undefined;
  prepareRead(
    model: IReadModel,
    options: Record<string, unknown>,
    first: boolean,
    related: ReadonlySet<string>,
  ): () => unknown;
};

export function scopeContractReadDb<M extends IReadModels>(
  source: IReadSource | IContractReadDb,
  models: M,
): IContractReadDb<M>;
export function scopeContractReadDb(
  source: IReadSource | IContractReadDb,
  declaredModels: IReadModels,
): unknown {
  const models = Object.freeze({ ...declaredModels });
  const relations: Record<string, Record<string, string>> = Object.fromEntries(
    Object.keys(models).map(name => [name, {}]),
  );
  mapValues(models, (model, name) => {
    const modelName = String(name);
    for (const descriptor of Object.values(model.table.shape)) {
      if (
        ('prepareRead' in source && isSubscribed(source, modelName)) ||
        !isAttributeDescriptor(descriptor) ||
        descriptor.references === undefined ||
        !Object.hasOwn(models, descriptor.references.tableName)
      ) {
        continue;
      }
      relations[modelName]![descriptor.references.relation] =
        descriptor.references.tableName;
      relations[descriptor.references.tableName]![
        descriptor.references.inverse
      ] = modelName;
    }
  });
  const check = (
    name: string,
    options: Record<string, unknown>,
    related?: Set<string>,
  ) => {
    const config = models[name];
    if (config === undefined) {
      throw makeZerospinError('contract-read-model-out-of-scope');
    }
    for (const key of Object.keys(options)) {
      if (
        !['columns', 'where', 'with', 'orderBy', 'limit', 'offset'].includes(
          key,
        )
      ) {
        throw makeZerospinError('contract-read-filter-invalid');
      }
    }
    if (options.orderBy !== undefined) {
      if (typeof options.orderBy !== 'object' || options.orderBy === null) {
        throw makeZerospinError('contract-read-filter-invalid');
      }
      mapValues(options.orderBy, (order, column) => {
        if (
          !Object.hasOwn(config.table.shape, column) ||
          !['asc', 'desc', undefined].includes(order)
        ) {
          throw makeZerospinError('contract-read-filter-invalid');
        }
      });
    }
    if (options.columns !== undefined) {
      if (typeof options.columns !== 'object' || options.columns === null) {
        throw makeZerospinError('contract-read-filter-invalid');
      }
      mapValues(options.columns, (included, column) => {
        if (
          !Object.hasOwn(config.table.shape, column) ||
          ![true, false, undefined].includes(included)
        ) {
          throw makeZerospinError('contract-read-filter-invalid');
        }
      });
    }
    for (const field of ['with', 'where'] as const) {
      const nested = options[field];
      if (nested === undefined) continue;
      if (typeof nested !== 'object' || nested === null) {
        throw makeZerospinError('contract-read-filter-invalid');
      }
      mapValues(nested, (value, key) => {
        if (field === 'where' && ['AND', 'OR', 'NOT'].includes(key)) {
          for (const branch of Array.isArray(value) ? value : [value]) {
            check(name, { where: branch }, related);
          }
          return;
        }
        if (field === 'where' && Object.hasOwn(config.table.shape, key)) {
          if (key === 'id' && 'prepareRead' in source) {
            assertSelectionIdFilter(
              aggregateSourceModel(source.aggregateModels, name),
              value,
            );
          }
          // Authored JSON codecs can map distinct decoded values to the same SQLite value.
          if (config.table.shape[key]?.kind === PrimitiveKind.Json) {
            related?.add(name);
          }
          return;
        }
        const relation = relations[name]?.[key];
        if (relation === undefined) {
          throw makeZerospinError('contract-read-relation-out-of-scope');
        }
        if (field === 'where' || value) related?.add(relation);
        if (value !== false && value !== undefined && value !== null) {
          check(
            relation,
            field === 'where'
              ? { where: value === true ? {} : value }
              : value === true
                ? {}
                : value,
            related,
          );
        }
      });
    }
  };
  const columnsFor = (name: string, options: Record<string, unknown>) => {
    const model = models[name];
    if (model === undefined) {
      throw makeZerospinError('contract-read-model-out-of-scope');
    }
    const available = Object.keys(model.table.shape);
    const columns = options.columns;
    if (typeof columns !== 'object' || columns === null) return available;
    const values = Object.values(columns);
    const excludeListed = values.includes(false) && !values.includes(true);
    return available.filter(field =>
      excludeListed
        ? Reflect.get(columns, field) !== false
        : Reflect.get(columns, field) === true,
    );
  };
  const limitOptions = (
    name: string,
    options: Record<string, unknown>,
  ): Record<string, unknown> => {
    const selected = columnsFor(name, options);
    // Drizzle needs a physical column when the caller selected none. The
    // extra ID is removed from the result before authored code receives it.
    const queryColumns = selected.length === 0 ? ['id'] : selected;
    const nested = options.with;
    const withRelations =
      typeof nested !== 'object' || nested === null
        ? nested
        : mapValues(nested, (value, relation) => {
            if (value === false || value === undefined || value === null) {
              return value;
            }
            const destination = relations[name]?.[relation];
            if (destination === undefined) {
              throw makeZerospinError('contract-read-relation-out-of-scope');
            }
            return limitOptions(
              destination,
              value === true
                ? {}
                : Schema.decodeUnknownSync(
                    Schema.Record(Schema.String, Schema.Unknown),
                  )(value),
            );
          });
    return {
      ...options,
      columns: Object.fromEntries(queryColumns.map(field => [field, true])),
      ...(nested === undefined ? {} : { with: withRelations }),
    };
  };
  const limitResult = (
    name: string,
    options: Record<string, unknown>,
    result: unknown,
  ): unknown => {
    if (Array.isArray(result)) {
      return result.map(row => limitResult(name, options, row));
    }
    if (result === undefined || result === null || typeof result !== 'object') {
      return result;
    }
    const row = Schema.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.Unknown),
    )(result);
    const allowed = new Set(columnsFor(name, options));
    const nested = options.with;
    const entries: Array<[string, unknown]> = [];
    mapValues(row, (value, field) => {
      if (allowed.has(field)) {
        entries.push([field, value]);
        return;
      }
      if (
        typeof nested !== 'object' ||
        nested === null ||
        !Object.hasOwn(nested, field)
      ) {
        return;
      }
      const relationOptions = Reflect.get(nested, field);
      const destination = relations[name]?.[field];
      if (
        destination === undefined ||
        relationOptions === false ||
        relationOptions == null
      ) {
        return;
      }
      const child =
        relationOptions === true
          ? {}
          : Schema.decodeUnknownSync(
              Schema.Record(Schema.String, Schema.Unknown),
            )(relationOptions);
      entries.push([field, limitResult(destination, child, value)]);
    });
    return Object.fromEntries(entries);
  };
  function read(
    model: IReadModel,
    options: Record<string, unknown>,
    first: boolean,
  ) {
    return Effect.suspend(() => {
      const name = model.modelName;
      if (!matchesReadModel(models[name], model)) {
        throw makeZerospinError('contract-read-model-out-of-scope');
      }
      const dependencies =
        'prepareRead' in source ? source.dependencies : undefined;
      const related = new Set<string>();
      check(name, options, related);
      dependencies?.record(name, options.where, related);
      const scopedOptions = limitOptions(name, options);
      if ('prepareRead' in source) {
        // Resolve Actor facts and encode predicates before reading stored rows.
        const execute = source.prepareRead(
          model,
          scopedOptions,
          first,
          related,
        );
        return readStoredRows(source.db, () =>
          aggregateSelectionResult(
            aggregateSourceModel(source.aggregateModels, name),
            limitResult(name, options, execute()),
            'columns' in options ||
              !aggregateSourceModel(source.aggregateResults, name),
          ),
        );
      }
      const sourceModel = source.models[name];
      if (sourceModel === undefined) {
        throw makeZerospinError('contract-read-model-out-of-scope');
      }
      // The owning read already decoded IDs. Apply only the narrower projection.
      const result: Effect.Effect<unknown> = first
        ? source.findFirst<IReadModel, {}>(sourceModel, scopedOptions)
        : source.findMany<IReadModel, {}>(sourceModel, scopedOptions);
      return Effect.map(result, rows => limitResult(name, options, rows));
    });
  }
  return Object.freeze({
    models,
    findFirst: (model: IReadModel, options = {}) => read(model, options, true),
    findFirstOrThrow: (model: IReadModel, options = {}) =>
      read(model, options, true).pipe(
        Effect.flatMap(row => {
          if (row !== undefined) return Effect.succeed(row);
          const failure = RowNotFound.make();
          if ('prepareRead' in source && source.fenceRequiredRows) {
            recordStoredReadFailure(source.db, failure);
          }
          return Effect.fail(failure);
        }),
      ),
    findMany: (model: IReadModel, options = {}) => read(model, options, false),
  });
}

/** Read the decoded relational schemas synchronously through the owning SQLite handle. */
export function makeContractReadDb<M extends IAnyModels>(
  props: IModelSources & {
    db: Readonly<Pick<IDb, 'query'>>;
    models: M;
    queryDb?: IModelSources;
    fenceRequiredRows?: boolean;
    dependencies?: IPredicateDependencies;
  },
): IContractReadDb<M> {
  const {
    db,
    models,
    dependencies,
    fenceRequiredRows = false,
    aggregateModels,
    serviceModels,
    queryDb = props,
  } = props;

  return scopeContractReadDb(
    {
      db,
      fenceRequiredRows,
      dependencies,
      aggregateModels,
      serviceModels,
      // Storage determines which keys to decode. A full read wraps only
      // the Aggregate subscriptions declared by this particular query DB.
      aggregateResults: queryDb.aggregateModels,
      prepareRead: (model, options, first) => {
        const query = db.query[model.modelName];
        if (query === undefined) {
          throw new Error(`Missing model query ${model.modelName}`);
        }
        const statement = first
          ? query.findFirst(options as Parameters<typeof query.findFirst>[0])
          : query.findMany(options as Parameters<typeof query.findMany>[0]);
        const prepared = statement.prepare();
        return () => prepared.all();
      },
    },
    models,
  );
}
