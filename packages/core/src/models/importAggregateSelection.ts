import {
  primitives,
  type IPrimitiveDescriptor,
  type IShape,
  type PrimitiveKind,
} from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import {
  isAggregateDefinition,
  type IAggregateDefinition,
} from '../aggregate/defineAggregate.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';

import { isModel, makeModel } from './make/makeModel.ts';
import { ResourceEnvelopeJsonCodec } from './ResourceEnvelopeJsonCodec.ts';
import type { IAnyModels, IModel } from './types.ts';

export type IAggregateSelectionImport<MODEL extends IModel = IModel> =
  Readonly<{
    aggregate: IAggregateDefinition;
    aggregateVersion: number;
    actorName: string;
    actorVersion: number;
    model: MODEL;
  }>;

const imports = new WeakMap<IModel, IAggregateSelectionImport>();

export function getAggregateSelectionImport(model: IModel) {
  return imports.get(model);
}

const selectionCommandPrefix = 'importSelection_';
export function selectionCommandName(modelName: string) {
  return `${selectionCommandPrefix}${modelName}`;
}

export function selectionImportForCommand(
  models: IAnyModels,
  commandName: string,
) {
  if (!commandName.startsWith(selectionCommandPrefix)) return;
  const model = models[commandName.slice(selectionCommandPrefix.length)];
  return model && getAggregateSelectionImport(model);
}

export const selectionPayload = {
  aggregateId: primitives.text(),
  upserted: primitives.json({
    schema: Schema.Array(ResourceEnvelopeJsonCodec),
  }),
  deleted: primitives.json({ schema: Schema.Array(Schema.String) }),
};

type IImportedColumn<COLUMN> = Extract<
  Omit<COLUMN, 'references' | 'unique'>,
  IPrimitiveDescriptor
>;
type IImportedAttributes<MODEL extends IModel> = {
  readonly [KEY in keyof MODEL['attributes']]: IImportedColumn<
    MODEL['attributes'][KEY]
  >;
} & {
  readonly aggregateId: { readonly kind: PrimitiveKind.Text };
  readonly resourceId: {
    readonly kind: PrimitiveKind.Id;
    readonly abbreviation: MODEL['abbreviation'];
  };
};

/** A Service can query the published fields and address the original Aggregate row. */
export function importAggregateSelection<const MODEL extends IModel>(
  props: IAggregateSelectionImport<MODEL>,
): IModel<
  IImportedAttributes<MODEL>,
  MODEL['abbreviation'],
  MODEL['modelName'],
  MODEL['version']
> & { readonly operations: never };
export function importAggregateSelection(
  props: IAggregateSelectionImport,
): unknown {
  const source = Schema.decodeUnknownSync(
    Schema.Struct({
      aggregate: Schema.declare(isAggregateDefinition),
      aggregateVersion: VersionSchema,
      actorName: Schema.NonEmptyString,
      actorVersion: VersionSchema,
      model: Schema.declare(isModel),
    }),
    { onExcessProperty: 'error' },
  )(props);
  const { model } = source;
  if (getAggregateSelectionImport(model)) {
    throw new Error('An imported selection cannot itself be published');
  }
  const { modelName, abbreviation, version } = model;
  const imported = makeModel({
    definition: { name: modelName, abbreviation },
    version,
    attributes: selectionAttributes(model.attributes, abbreviation),
    indexes: [],
  });
  Object.defineProperty(imported, 'operations', {
    enumerable: false,
    get() {
      throw new Error(`Imported selection ${modelName} is read-only`);
    },
  });
  imports.set(imported, Object.freeze(source));
  return imported;
}

function selectionAttributes(attributes: IShape, abbreviation: string): IShape {
  for (const field of ['aggregateId', 'resourceId']) {
    if (Object.hasOwn(attributes, field)) {
      throw new Error(`Selection import reserves attribute ${field}`);
    }
  }
  // References and uniqueness on the source are local to a single Aggregate.
  return {
    ...mapValues(
      attributes,
      ({ references: _references, unique: _unique, ...column }) => column,
    ),
    aggregateId: primitives.text(),
    resourceId: primitives.id({ abbreviation }),
  };
}
