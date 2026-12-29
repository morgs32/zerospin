import {
  primitives,
  type IPrimitiveDescriptor,
  type IShape,
  type PrimitiveKind,
} from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { isModel, makeModel } from './make/makeModel.ts';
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

type IAggregateAddress<MODEL extends IModel> = {
  readonly aggregateId: { readonly kind: PrimitiveKind.Text };
  readonly resourceId: {
    readonly kind: PrimitiveKind.Id;
    readonly abbreviation: MODEL['abbreviation'];
  };
};

type ISelectionModels<
  NAME extends string,
  MODELS extends IAnyModels,
  ADDRESS extends boolean,
> = {
  readonly [K in keyof MODELS]: IModel<
    ISelectedAttributes<MODELS[K]> &
      (ADDRESS extends true ? IAggregateAddress<MODELS[K]> : {}),
    MODELS[K]['abbreviation'],
    `${NAME}_${K & string}`,
    MODELS[K]['version']
  > & { readonly operations: never };
};

export type INamespaces = Readonly<Record<string, IAnyModels>>;
export type ISubscriptionModels<SOURCES, ADDRESS extends boolean> = {
  readonly [N in keyof SOURCES as SOURCES[N] extends null
    ? never
    : N]: SOURCES[N] extends {
    actor: { exposedModels: infer M extends IAnyModels };
  }
    ? ISelectionModels<N & string, M, ADDRESS>
    : never;
};

type ISelectedModel<NAMESPACES extends INamespaces> = {
  [N in keyof NAMESPACES]: NAMESPACES[N][keyof NAMESPACES[N]];
}[keyof NAMESPACES];

export type IFlatModels<NAMESPACES extends INamespaces> = {
  readonly [MODEL in ISelectedModel<NAMESPACES> as MODEL['modelName']]: MODEL;
};

export function aggregateSelectionAddress(abbreviation: string) {
  return {
    aggregateId: primitives.text(),
    resourceId: primitives.id({ abbreviation }),
  };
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
    aggregateSelectionAddress,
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
  return selectionModels(namespace, exposedModels, serviceModels, () => ({}));
}

function selectionModels(
  namespace: string,
  exposedModels: IAnyModels,
  cache: WeakMap<IModel, Map<string, IModel>>,
  address: (abbreviation: string) => IShape,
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
      const selected = makeSelectedModel(
        namespace,
        model,
        address(model.abbreviation),
      );
      byNamespace.set(namespace, selected);
      selections.set(selected, model);
      return selected;
    }),
  );
}

/** A selection can omit related rows. Only the source owns its constraints. */
function makeSelectedModel(namespace: string, model: IModel, address: IShape) {
  for (const field of Object.keys(address)) {
    if (Object.hasOwn(model.attributes, field)) {
      throw new Error(`Subscription reserves attribute ${field}`);
    }
  }
  const { abbreviation, version } = model;
  const name = selectionModelName(namespace, model.modelName);
  const attributes: IShape = {
    ...mapValues(
      model.attributes,
      ({ references: _references, unique: _unique, ...column }) => column,
    ),
    ...address,
  };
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
