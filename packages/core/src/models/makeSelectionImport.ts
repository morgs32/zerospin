import type { IPrimitiveDescriptor, IShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import type { IOperationDefinitions } from '../contracts/operationDefinition.ts';
import { getOperationLeaves } from '../contracts/operationSchema.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';

import { isModel, makeModel } from './make/makeModel.ts';
import type { IAnyModels, IModel } from './types.ts';

export const selectionImportFields = {
  actorName: Schema.NonEmptyString,
  actorVersion: VersionSchema,
  namespace: Schema.NonEmptyString,
  model: Schema.declare(isModel),
};

export type IImportedAttributes<MODEL extends IModel> = {
  readonly [KEY in keyof MODEL['attributes']]: Extract<
    Omit<MODEL['attributes'][KEY], 'references' | 'unique'>,
    IPrimitiveDescriptor
  >;
};

const importedModels = new WeakSet<IModel>();

export function isSelectionImport(model: IModel) {
  return importedModels.has(model);
}

/** A selection can omit related rows. Only the source owns its constraints. */
export function makeSelectionImport(props: {
  model: IModel;
  address?: IShape;
}) {
  const { model, address = {} } = props;
  if (isSelectionImport(model)) {
    throw new Error('An imported selection cannot itself be published');
  }
  for (const field of Object.keys(address)) {
    if (Object.hasOwn(model.attributes, field)) {
      throw new Error(`Selection import reserves attribute ${field}`);
    }
  }
  const { modelName, abbreviation, version } = model;
  const attributes: IShape = {
    ...mapValues(
      model.attributes,
      ({ references: _references, unique: _unique, ...column }) => column,
    ),
    ...address,
  };
  const imported = makeModel({
    definition: { name: modelName, abbreviation },
    version,
    attributes,
    indexes: [],
  });
  Object.defineProperty(imported, 'operations', {
    enumerable: false,
    get() {
      throw new Error(`Imported selection ${modelName} is read-only`);
    },
  });
  importedModels.add(imported);
  return imported;
}

/** A different descriptor for the same table must not bypass the import grant. */
export function assertNoSelectionWrites(props: {
  imports: IAnyModels;
  contracts: IAnyContracts;
  extensions: Readonly<Record<string, { operations: IOperationDefinitions }>>;
}) {
  const { imports, contracts, extensions } = props;
  for (const declaration of [
    ...Object.values(contracts),
    ...Object.values(extensions),
  ]) {
    for (const operation of getOperationLeaves(declaration.operations)) {
      if (!('model' in operation)) continue;
      const { model } = operation;
      if (isSelectionImport(model) || Object.hasOwn(imports, model.modelName)) {
        throw new Error(`Imported selection ${model.modelName} is read-only`);
      }
    }
  }
}
