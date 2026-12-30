import {
  makeAbbreviationIdSchema,
  type IInferIdFromAbbreviation,
  type IPrimitiveDescriptor,
  type IShape,
} from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { isModel, makeModel } from './make/makeModel.ts';
import { prefixId } from './prefixId.ts';
import type { IAnyModels, IModel } from './types.ts';

// The first underscore separates the namespace from the original model name.
export const NamespaceSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9]*$/),
);

export function selectionModelName(namespace: string, modelName: string) {
  return `${namespace}_${modelName}`;
}

type ISelectedAttributes<MODEL extends IModel> = {
  readonly [KEY in keyof MODEL['attributes']]: Extract<
    Omit<MODEL['attributes'][KEY], 'references' | 'unique'>,
    IPrimitiveDescriptor
  >;
};

type IAggregateSelection<MODEL extends IModel> = {
  readonly aggregateSource: MODEL;
  whereSource(props: {
    aggregateId: string;
    id: IInferIdFromAbbreviation<MODEL['abbreviation']>;
  }): { id: { eq: IInferIdFromAbbreviation<MODEL['abbreviation']> } };
};

type ISelectionModels<
  NAME extends string,
  MODELS extends IAnyModels,
  AGGREGATE extends boolean,
> = {
  readonly [K in keyof MODELS]: IModel<
    ISelectedAttributes<MODELS[K]>,
    MODELS[K]['abbreviation'],
    `${NAME}_${K & string}`,
    MODELS[K]['version']
  > & { readonly operations: never } & (AGGREGATE extends true
      ? IAggregateSelection<MODELS[K]>
      : {});
};

export type INamespaces = Readonly<Record<string, IAnyModels>>;
export type ISubscriptionModels<SOURCES, AGGREGATE extends boolean> = {
  readonly [N in keyof SOURCES as SOURCES[N] extends null
    ? never
    : N]: SOURCES[N] extends {
    actor: { exposedModels: infer M extends IAnyModels };
  }
    ? ISelectionModels<N & string, M, AGGREGATE>
    : never;
};

type ISelectedModel<NAMESPACES extends INamespaces> = {
  [N in keyof NAMESPACES]: NAMESPACES[N][keyof NAMESPACES[N]];
}[keyof NAMESPACES];

export type IFlatModels<NAMESPACES extends INamespaces> = {
  readonly [MODEL in ISelectedModel<NAMESPACES> as MODEL['modelName']]: MODEL;
};

// The table identifies the namespace and model. A length prefix keeps the
// two remaining parts unambiguous even when either ID contains a separator.
function sourcePrefix(model: IModel, aggregateId: string) {
  return prefixId(model, `${aggregateId.length}:${aggregateId}`);
}

function aggregateSelectionKey(model: IModel, aggregateId: string, id: string) {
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

export function assertSelectionIdFilter(model: unknown, filter: unknown) {
  if (
    filter !== undefined &&
    isAggregateSelectionModel(model) &&
    (typeof filter !== 'object' ||
      filter === null ||
      !sourceFilters.has(filter))
  ) {
    throw new Error(
      `Filter ${model.modelName} by ID using whereSource({ aggregateId, id })`,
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

export function isAggregateSelectionModel(
  model: unknown,
): model is IModel & IAggregateSelection<IModel> {
  return isModel(model) && 'aggregateSource' in model;
}

// Browser Session declarations and the consuming release must reference the
// same models. Source pins belong to the release, never to these shared values.
const aggregateModels = new WeakMap<IModel, Map<string, IModel>>();
const serviceModels = new WeakMap<IModel, Map<string, IModel>>();
const selections = new WeakMap<IModel, IModel>();

export function selectionSource(model: IModel) {
  return selections.get(model);
}

export function aggregateSelectionModels<
  const NAME extends string,
  const MODELS extends IAnyModels,
>(namespace: NAME, exposedModels: MODELS): ISelectionModels<NAME, MODELS, true>;
export function aggregateSelectionModels(
  namespace: string,
  exposedModels: IAnyModels,
): unknown {
  return selectionModels(
    namespace,
    exposedModels,
    aggregateModels,
    (name, model) => {
      const selected = makeSelectedModel(name, model);
      Object.defineProperties(selected, {
        aggregateSource: { value: model },
        whereSource: {
          value(props: { aggregateId: string; id: string }) {
            const { aggregateId, id } = props;
            return sourceFilter({
              eq: aggregateSelectionKey(model, aggregateId, id),
            });
          },
        },
      });
      return selected;
    },
  );
}

export function serviceSelectionModels<
  const NAME extends string,
  const MODELS extends IAnyModels,
>(
  namespace: NAME,
  exposedModels: MODELS,
): ISelectionModels<NAME, MODELS, false>;
export function serviceSelectionModels(
  namespace: string,
  exposedModels: IAnyModels,
): unknown {
  return selectionModels(
    namespace,
    exposedModels,
    serviceModels,
    makeSelectedModel,
  );
}

function selectionModels(
  namespace: string,
  exposedModels: IAnyModels,
  cache: WeakMap<IModel, Map<string, IModel>>,
  make: (namespace: string, model: IModel) => IModel,
) {
  Schema.decodeUnknownSync(NamespaceSchema)(namespace);
  return Object.freeze(
    mapValues(exposedModels, (model, key) => {
      if (!isModel(model) || model.modelName !== key || selections.has(model)) {
        throw new Error(
          `Expected a canonical exposed model for ${namespace}.${key}`,
        );
      }
      let byNamespace = cache.get(model);
      if (!byNamespace) {
        byNamespace = new Map();
        cache.set(model, byNamespace);
      }
      const existing = byNamespace.get(namespace);
      if (existing) return existing;
      const selected = make(namespace, model);
      byNamespace.set(namespace, selected);
      selections.set(selected, model);
      return selected;
    }),
  );
}

/** A selection can omit related rows. Only the source owns its constraints. */
function makeSelectedModel(namespace: string, model: IModel) {
  const { abbreviation, version } = model;
  const name = selectionModelName(namespace, model.modelName);
  const attributes: IShape = mapValues(
    model.attributes,
    ({ references: _references, unique: _unique, ...column }) => column,
  );
  const selected = makeModel({
    definition: { name, abbreviation },
    version,
    attributes,
    indexes: [],
  });
  Object.defineProperty(selected, 'operations', {
    enumerable: false,
    get() {
      throw new Error(`Subscribed model ${name} is read-only`);
    },
  });
  return selected;
}
