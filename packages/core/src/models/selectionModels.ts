import {
  makeAbbreviationIdSchema,
  makeTable,
  type IInferIdFromAbbreviation,
  type IShape,
} from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { prefixId } from './prefixId.ts';
import type { IAnyModels, IModel } from './types.ts';

export type ISubscriptionGroups = Readonly<Record<string, IAnyModels>>;
export type ISubscriptionModels<SOURCES> = {
  readonly [N in keyof SOURCES as SOURCES[N] extends null
    ? never
    : N]: SOURCES[N] extends {
    actor: { exposedModels: infer M extends IAnyModels };
  }
    ? M
    : never;
};

type ISelectedModel<GROUPS extends ISubscriptionGroups> = {
  [N in keyof GROUPS]: GROUPS[N][keyof GROUPS[N]];
}[keyof GROUPS];

export type IFlatModels<GROUPS extends ISubscriptionGroups> = {
  readonly [MODEL in ISelectedModel<GROUPS> as MODEL['modelName']]: MODEL;
};

// A direct import must work in either database. Only the registry determines
// whether a full read also returns the Aggregate instance that supplied it.
export declare const aggregateSource: unique symbol;
export type IAggregateSourceModels<M extends IAnyModels> = {
  readonly [K in keyof M]: M[K] & { readonly [aggregateSource]?: M[K] };
};

const selectedModels = new WeakMap<object, IAnyModels>();
const aggregateSources = new WeakSet<object>();

export function bindSubscribedModels(owned: IAnyModels, selected: IAnyModels) {
  const captured = Object.freeze({ ...selected });
  const models = Object.freeze({ ...owned, ...captured });
  selectedModels.set(models, captured);
  return models;
}

export function bindAggregateSources(owned: IAnyModels, selected: IAnyModels) {
  const models = bindSubscribedModels(owned, selected);
  aggregateSources.add(models);
  return models;
}

export function aggregateSourceModel(models: object, name: string) {
  if (!aggregateSources.has(models)) return undefined;
  const sources = selectedModels.get(models);
  return sources && Object.hasOwn(sources, name) ? sources[name] : undefined;
}

export function isSubscribed(models: object, name: string) {
  const selected = selectedModels.get(models);
  return selected !== undefined && Object.hasOwn(selected, name);
}

// A selection can omit related rows. Different Aggregate instances can also
// supply identical unique values. Keep the codecs and primary key alone.
export function resourceTable(models: IAnyModels, model: IModel) {
  if (!isSubscribed(models, model.modelName)) return model.table;
  const shape: IShape = mapValues(
    model.table.shape,
    ({ references: _references, unique: _unique, ...column }) => column,
  );
  return makeTable({ name: model.modelName, shape, indexes: [] });
}

// A length prefix keeps the two IDs unambiguous even with separators.
function sourcePrefix<const A extends string>(
  model: { abbreviation: A },
  aggregateId: string,
) {
  return prefixId(model, `${aggregateId.length}:${aggregateId}`);
}

function aggregateSelectionKey<const A extends string>(
  model: { abbreviation: A },
  aggregateId: string,
  id: string,
) {
  return `${sourcePrefix(model, aggregateId)}:${id}` as const;
}

export function decodeAggregateSelectionKey(model: IModel, key: string) {
  const start = model.abbreviation.length + 1;
  const offset = key.indexOf(':', start) + 1;
  const end = offset + Number(key.slice(start, offset - 1));
  const aggregateId = key.slice(offset, end);
  const id = Schema.decodeUnknownSync(
    makeAbbreviationIdSchema(model.abbreviation),
  )(key.slice(end + 1));
  if (!aggregateId || aggregateSelectionKey(model, aggregateId, id) !== key) {
    throw new Error(`Invalid Aggregate selection key for ${model.modelName}`);
  }
  return { aggregateId, id };
}

// An original ID can itself look exactly like a different row's storage key.
// Accept only the immutable predicates created with the Aggregate address.
const sourceFilters = new WeakSet<object>();

function sourceFilter<FILTER extends object>(id: FILTER) {
  sourceFilters.add(Object.freeze(id));
  return { id };
}

export function whereSource<MODEL extends IModel>(
  model: MODEL,
  props: {
    aggregateId: string;
    id: IInferIdFromAbbreviation<MODEL['abbreviation']>;
  },
): { id: { eq: IInferIdFromAbbreviation<MODEL['abbreviation']> } } {
  const { aggregateId, id } = props;
  return sourceFilter({
    eq: aggregateSelectionKey<MODEL['abbreviation']>(model, aggregateId, id),
  });
}

export function assertSelectionIdFilter(
  model: IModel | undefined,
  filter: unknown,
) {
  if (
    filter !== undefined &&
    model !== undefined &&
    (typeof filter !== 'object' ||
      filter === null ||
      !sourceFilters.has(filter))
  ) {
    throw new Error(
      `Filter ${model.modelName} by ID using whereSource(model, { aggregateId, id })`,
    );
  }
}

/** The half-open SQLite range covers exactly this Aggregate's ':' separator. */
export function aggregateSelectionRange(model: IModel, aggregateId: string) {
  const prefix = sourcePrefix(model, aggregateId);
  return sourceFilter({
    gte: `${prefix}:` as const,
    lt: `${prefix};` as const,
  });
}
