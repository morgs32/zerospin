import {
  makeAbbreviationIdSchema,
  makeTable,
  type IInferIdFromAbbreviation,
  type IShape,
} from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import type {
  IAggregateSubscriptions,
  IServiceSubscriptions,
} from '../declaration/subscriptions.ts';

import { checkOwnedReferences } from './checkOwnedReferences.ts';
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

// A direct model import works in either database. The registry alone determines
// which tables omit publisher relations and which rows carry an Aggregate ID.
export declare const subscriptionSource: unique symbol;
export type IAggregateSourceModels<M extends IAnyModels> = {
  readonly [K in keyof M]: M[K] & {
    readonly [subscriptionSource]?: { aggregate: M[K] };
  };
};
export type IServiceSourceModels<M extends IAnyModels> = {
  readonly [K in keyof M]: M[K] & {
    readonly [subscriptionSource]?: { service: M[K] };
  };
};

export type ISubscriptionSources =
  | IAggregateSubscriptions
  | IServiceSubscriptions;

export type IVisibleModels<M extends IAnyModels, SOURCES> = M &
  (SOURCES[keyof SOURCES] extends { readonly aggregate: object }
    ? IAggregateSourceModels<IFlatModels<ISubscriptionModels<SOURCES>>>
    : IServiceSourceModels<IFlatModels<ISubscriptionModels<SOURCES>>>);

export type IModelSources = {
  readonly serviceModels?: IAnyModels | undefined;
  readonly aggregateModels?: IAnyModels | undefined;
};

export type IModelDeclarations<
  M extends IAnyModels = IAnyModels,
  SOURCES extends ISubscriptionSources = ISubscriptionSources,
> = IModelSources & {
  readonly models: M;
  readonly subscriptions?: SOURCES | undefined;
};

/** Resolve local tables from the declarations at the point of use. Sessions
 * carry the source models directly and never load an executable release. */
export function resolveModels<D extends IModelDeclarations>(
  declarations: D,
): IModelSources & {
  models: D extends { subscriptions: infer S }
    ? IVisibleModels<D['models'], S>
    : D['models'];
};
export function resolveModels(declarations: IModelDeclarations) {
  const { models, subscriptions, aggregateModels, serviceModels } =
    declarations;
  if (!subscriptions || !Object.keys(subscriptions).length) {
    return { models, aggregateModels, serviceModels };
  }
  const first = Object.values(subscriptions)[0]!;
  const fromAggregate = 'aggregate' in first;
  const selected = Object.freeze(
    subscriptionModels(
      mapValues(subscriptions, source => {
        if (
          'aggregate' in source !== fromAggregate ||
          'service' in source === fromAggregate
        ) {
          throw new Error(
            'Subscriptions require exactly one publisher kind per release',
          );
        }
        return source.actor.exposedModels;
      }),
    ),
  );
  validateOwnership(models, selected);
  return {
    models: Object.freeze({ ...models, ...selected }),
    aggregateModels: fromAggregate ? selected : undefined,
    serviceModels: fromAggregate ? undefined : selected,
  };
}

export function subscriptionModels(subscriptions: ISubscriptionGroups) {
  const models: Record<string, IModel> = Object.create(null);
  const names = new Set<string>();
  mapValues(subscriptions, (group, actor) => {
    mapValues(group, (model, key) => {
      if (key !== model.modelName) {
        throw new Error(
          `Expected a canonical exposed model for ${actor}.${key}`,
        );
      }
      if (names.has(key.toLowerCase())) {
        throw new Error(`Duplicate subscribed model ${key}`);
      }
      names.add(key.toLowerCase());
      models[model.modelName] = model;
    });
  });
  return models;
}

export function validateOwnership(owned: IAnyModels, selected: IAnyModels) {
  const names = new Set(Object.keys(selected).map(name => name.toLowerCase()));
  mapValues(owned, (model, name) => {
    if (
      names.has(name.toLowerCase()) ||
      names.has(model.modelName.toLowerCase())
    ) {
      throw new Error(
        `Subscribed model ${name} cannot be owned by the consuming release`,
      );
    }
    const checked = checkOwnedReferences(model, names);
    if (checked !== true) throw new Error(checked);
  });
  return names;
}

export function visibleModels<D extends IModelDeclarations>(declarations: D) {
  return resolveModels(declarations).models;
}

export function aggregateSourceModel(
  aggregateModels: IAnyModels | undefined,
  name: string,
) {
  return aggregateModels && Object.hasOwn(aggregateModels, name)
    ? aggregateModels[name]
    : undefined;
}

export function isSubscribed(sources: IModelSources, name: string) {
  return (
    aggregateSourceModel(sources.aggregateModels, name) !== undefined ||
    (sources.serviceModels !== undefined &&
      Object.hasOwn(sources.serviceModels, name))
  );
}

// A selection can omit related rows. Different Aggregate instances can also
// supply identical unique values. Keep the codecs and primary key alone.
export function resourceTable(
  sources: IModelSources,
  model: Pick<IModel, 'table' | 'modelName'>,
) {
  if (!isSubscribed(sources, model.modelName)) return model.table;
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

export function aggregateSelectionKey<const A extends string>(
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
