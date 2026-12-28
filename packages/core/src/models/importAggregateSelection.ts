import { primitives, type PrimitiveKind } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import {
  isAggregateDefinition,
  type IAggregateDefinition,
} from '../aggregate/defineAggregate.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';

import {
  makeSelectionImport,
  selectionImportFields,
  type IImportedAttributes,
} from './makeSelectionImport.ts';
import type { IModel } from './types.ts';

export type IAggregateSelectionImport<MODEL extends IModel = IModel> =
  Readonly<{
    aggregate: IAggregateDefinition;
    aggregateVersion: number;
    actorName: string;
    actorVersion: number;
    namespace: string;
    model: MODEL;
  }>;

const imports = new WeakMap<IModel, IAggregateSelectionImport>();

export function getAggregateSelectionImport(model: IModel) {
  return imports.get(model);
}

type IAggregateImportAttributes<MODEL extends IModel> =
  IImportedAttributes<MODEL> & {
    readonly aggregateId: { readonly kind: PrimitiveKind.Text };
    readonly resourceId: {
      readonly kind: PrimitiveKind.Id;
      readonly abbreviation: MODEL['abbreviation'];
    };
  };

export function aggregateSelectionAddress(abbreviation: string) {
  return {
    aggregateId: primitives.text(),
    resourceId: primitives.id({ abbreviation }),
  };
}

/** A Service can query the published fields and address the original Aggregate row. */
export function importAggregateSelection<const MODEL extends IModel>(
  props: IAggregateSelectionImport<MODEL>,
): IModel<
  IAggregateImportAttributes<MODEL>,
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
      ...selectionImportFields,
    }),
    { onExcessProperty: 'error' },
  )(props);
  const imported = makeSelectionImport({
    model: source.model,
    address: aggregateSelectionAddress(source.model.abbreviation),
  });
  imports.set(imported, Object.freeze(source));
  return imported;
}
