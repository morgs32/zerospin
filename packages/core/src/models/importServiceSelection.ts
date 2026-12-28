import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';
import {
  isServiceDefinition,
  type IServiceDefinition,
} from '../service/defineService.ts';

import {
  makeSelectionImport,
  selectionImportFields,
  type IImportedAttributes,
} from './makeSelectionImport.ts';
import type { IModel } from './types.ts';

export type IServiceSelectionImport<MODEL extends IModel = IModel> = Readonly<{
  service: IServiceDefinition;
  serviceVersion: number;
  actorName: string;
  actorVersion: number;
  namespace: string;
  model: MODEL;
}>;

const imports = new WeakMap<IModel, IServiceSelectionImport>();

export function getServiceSelectionImport(model: IModel) {
  return imports.get(model);
}

/** Each Aggregate instance reads its own selection of the Service's original rows. */
export function importServiceSelection<const MODEL extends IModel>(
  props: IServiceSelectionImport<MODEL>,
): IModel<
  IImportedAttributes<MODEL>,
  MODEL['abbreviation'],
  MODEL['modelName'],
  MODEL['version']
> & { readonly operations: never };
export function importServiceSelection(
  props: IServiceSelectionImport,
): unknown {
  const source = Schema.decodeUnknownSync(
    Schema.Struct({
      service: Schema.declare(isServiceDefinition),
      serviceVersion: VersionSchema,
      ...selectionImportFields,
    }),
    { onExcessProperty: 'error' },
  )(props);
  const imported = makeSelectionImport({ model: source.model });
  imports.set(imported, Object.freeze(source));
  return imported;
}
