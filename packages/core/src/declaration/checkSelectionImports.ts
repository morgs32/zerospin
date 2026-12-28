import { encodeShape } from '@zerospin/shapes';
import { isEqual, mapValues, pick } from 'es-toolkit';

import type { IAggregateSpec } from '../aggregate/AggregateSpecSchema.ts';
import type { ContractSpecSchema } from '../contracts/ContractSpecSchema.ts';
import { aggregateSelectionAddress } from '../models/importAggregateSelection.ts';
import {
  selectionCommandName,
  selectionCommandPayload,
} from '../models/selectionInput.ts';
import type { IModelSpec } from '../models/types.ts';
import type { IServiceSpec } from '../service/ServiceSpecSchema.ts';

import type { IActorSpec } from './ReleaseSpecSchemas.ts';

/** Importing flattens Aggregate-local relationships and adds the original row address. */
export function matchesPublishedAggregateModel(
  source: IModelSpec,
  imported: IModelSpec,
) {
  const address = encodeShape(aggregateSelectionAddress(source.abbreviation));
  return matchesPublishedModel(source, imported, address);
}

export function matchesPublishedModel(
  source: IModelSpec,
  imported: IModelSpec,
  address: ReturnType<typeof encodeShape> = {},
) {
  const { abbreviation, attributesShape, propertiesShape } = source;
  const framework = pick(propertiesShape, [
    'id',
    'modelName',
    'version',
    'createdAt',
    'updatedAt',
  ]);
  const attributes = {
    ...mapValues(attributesShape, descriptor => {
      const column = { ...descriptor, unique: false };
      if ('references' in column) delete column.references;
      return column;
    }),
    ...address,
  };
  return (
    source.version === imported.version &&
    abbreviation === imported.abbreviation &&
    !Object.keys(address).some(name => Object.hasOwn(attributesShape, name)) &&
    isEqual(Object.keys(attributes).sort(), imported.attributes) &&
    isEqual(imported.attributesShape, attributes) &&
    isEqual(imported.propertiesShape, { ...framework, ...attributes }) &&
    imported.indexes.length === 0
  );
}

/** Only the generated System grant can write the models in one namespace. */
export function checkSelectionImports(
  release: IServiceSpec | IAggregateSpec,
  actors: readonly IActorSpec[],
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
) {
  const { imports } = release;
  if (!imports) return true;
  const system = actors.find(actor => actor.name === 'system');
  for (const name of Object.keys(imports)) {
    const pin = imports[name];
    if (!pin || !Object.hasOwn(release.models, name)) {
      return 'Unknown selection import';
    }
    const command = selectionCommandName(pin.namespace);
    const contract = contracts[command]?.[1];
    if (
      system?.contracts[command] !== 1 ||
      release.contracts[command] !== 1 ||
      system.guards.includes(command) ||
      release.extensions?.[command] ||
      actors.some(
        actor =>
          actor !== system &&
          (Object.hasOwn(actor.contracts, command) ||
            Object.hasOwn(actor.deprecated.contracts, command)),
      ) ||
      !contract ||
      !isEqual(contract.payloadShape, encodeShape(selectionCommandPayload)) ||
      !isEqual(
        contract.operations
          .filter(
            operation =>
              'model' in operation && operation.model.modelName === name,
          )
          .map(operation => operation.operationName)
          .sort(),
        ['create', 'delete', 'update'],
      ) ||
      contract.operations.some(
        operation =>
          !('model' in operation) ||
          imports[operation.model.modelName]?.namespace !== pin.namespace ||
          operation.model.version !== release.models[operation.model.modelName],
      )
    ) {
      return `Selection import ${name} requires its generated System grant`;
    }
  }
  for (const command of Object.keys(release.contracts)) {
    const version = release.contracts[command];
    const contract =
      version === undefined ? undefined : contracts[command]?.[version];
    for (const operation of contract?.operations ?? []) {
      if (
        'model' in operation &&
        Object.hasOwn(imports, operation.model.modelName) &&
        selectionCommandName(imports[operation.model.modelName]!.namespace) !==
          command
      ) {
        return 'Imported selections are read-only';
      }
    }
  }
  for (const extension of Object.values(release.extensions ?? {})) {
    if (
      extension.operations.some(
        operation =>
          'model' in operation &&
          Object.hasOwn(imports, operation.model.modelName),
      )
    ) {
      return 'Imported selections are read-only';
    }
  }
  return true;
}
