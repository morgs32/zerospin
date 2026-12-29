import { encodeShape } from '@zerospin/shapes';
import { isEqual, mapValues, pick } from 'es-toolkit';

import type { IAggregateSpec } from '../aggregate/AggregateSpecSchema.ts';
import type { ContractSpecSchema } from '../contracts/ContractSpecSchema.ts';
import {
  isSelectionCommand,
  selectionCommandName,
  selectionCommandPayload,
} from '../models/selectionInput.ts';
import { aggregateSelectionAddress } from '../models/selectionModels.ts';
import type { IModelSpec } from '../models/types.ts';
import type { IServiceSpec } from '../service/ServiceSpecSchema.ts';

import type { IActorSpec } from './ReleaseSpecSchemas.ts';

/** A subscription flattens Aggregate-local relationships and adds the original row address. */
export function matchesSelectedAggregateModel(
  source: IModelSpec,
  selected: IModelSpec,
) {
  const address = encodeShape(aggregateSelectionAddress(source.abbreviation));
  return matchesSelectedModel(source, selected, address);
}

export function matchesSelectedModel(
  source: IModelSpec,
  selected: IModelSpec,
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
    source.version === selected.version &&
    abbreviation === selected.abbreviation &&
    !Object.keys(address).some(name => Object.hasOwn(attributesShape, name)) &&
    isEqual(Object.keys(attributes).sort(), selected.attributes) &&
    isEqual(selected.attributesShape, attributes) &&
    isEqual(selected.propertiesShape, { ...framework, ...attributes }) &&
    selected.indexes.length === 0
  );
}

/** Only the generated System grant can write the models in one namespace. */
export function checkSubscriptionGrants(
  release: IServiceSpec | IAggregateSpec,
  actors: readonly IActorSpec[],
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
) {
  const system = actors.find(actor => actor.name === 'system');
  const writers = new Map<string, string>();
  const grants = new Set<string>();
  for (const namespace of Object.keys(release.subscriptions ?? {})) {
    const command = selectionCommandName(namespace);
    grants.add(command);
    const version = release.contracts[command];
    const contract =
      version === undefined ? undefined : contracts[command]?.[version];
    if (
      version === undefined ||
      version > release.version ||
      system?.contracts[command] !== version ||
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
      !Object.keys(contract.models).length ||
      contract.operations.some(
        operation =>
          !('model' in operation) ||
          !Object.hasOwn(contract.models, operation.model.modelName) ||
          operation.model.version !== release.models[operation.model.modelName],
      )
    ) {
      return `Subscription ${namespace} requires its generated System grant`;
    }
    for (const name of Object.keys(contract.models)) {
      if (
        !name.startsWith(`${namespace}_`) ||
        !isEqual(
          contract.operations
            .filter(
              operation =>
                'model' in operation && operation.model.modelName === name,
            )
            .map(operation => operation.operationName)
            .sort(),
          ['create', 'delete', 'update'],
        )
      ) {
        return `Subscription ${namespace} requires its generated System grant`;
      }
      writers.set(name, command);
    }
  }
  for (const command of Object.keys(release.contracts)) {
    if (isSelectionCommand(command) && !grants.has(command)) {
      return `Missing subscription for ${command}`;
    }
    const version = release.contracts[command];
    const contract =
      version === undefined ? undefined : contracts[command]?.[version];
    for (const operation of contract?.operations ?? []) {
      if (
        'model' in operation &&
        writers.has(operation.model.modelName) &&
        writers.get(operation.model.modelName) !== command
      ) {
        return 'Subscribed models are read-only';
      }
    }
  }
  for (const extension of Object.values(release.extensions ?? {})) {
    if (
      extension.operations.some(
        operation =>
          'model' in operation && writers.has(operation.model.modelName),
      )
    ) {
      return 'Subscribed models are read-only';
    }
  }
  return true;
}
