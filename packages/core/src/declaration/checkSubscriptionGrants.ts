import { encodeShape } from '@zerospin/shapes';
import { isEqual } from 'es-toolkit';

import { checkSubscriptionPublishers } from '../actor/isSubscriptionActor.ts';
import type { IAggregateSpec } from '../aggregate/AggregateSpecSchema.ts';
import type { ContractSpecSchema } from '../contracts/ContractSpecSchema.ts';
import { checkOwnedReferences } from '../models/checkOwnedReferences.ts';
import {
  isSelectionCommand,
  selectionCommandName,
  selectionCommandPayload,
} from '../models/selectionInput.ts';
import type { IModelSpec } from '../models/types.ts';
import type { IServiceSpec } from '../service/ServiceSpecSchema.ts';

import type { IActorSpec } from './ReleaseSpecSchemas.ts';

export function checkSubscriptionKeys(
  subscriptions: Readonly<Record<string, { actorName: string }>>,
) {
  const key = Object.keys(subscriptions).find(
    name => name !== subscriptions[name]?.actorName,
  );
  return key === undefined
    ? true
    : `Subscription key ${key} must match Actor ${subscriptions[key]!.actorName}`;
}

/** Each subscribed model has exactly one writer, its Actor's generated System command. */
export function checkSubscriptionGrants(
  release: IServiceSpec | IAggregateSpec,
  actors: readonly IActorSpec[],
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
  models: Readonly<Record<string, Readonly<Record<number, IModelSpec>>>>,
) {
  const system = actors.find(actor => actor.name === 'system');
  const writers = new Map<string, string>();
  // SQLite resolves table names case-insensitively even for quoted identifiers.
  const subscribedTables = new Set<string>();
  const grants = new Set<string>();
  for (const actorName of Object.keys(release.subscriptions ?? {})) {
    const command = selectionCommandName(actorName);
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
      Object.keys(contract.commandOperations).length > 0 ||
      contract.operations.some(
        operation =>
          !('model' in operation) ||
          !Object.hasOwn(contract.models, operation.model.modelName) ||
          operation.model.version !== release.models[operation.model.modelName],
      )
    ) {
      return `Subscription ${actorName} requires its generated System grant`;
    }
    for (const name of Object.keys(contract.models)) {
      // Import operations replay the publisher's timestamps. Check even a
      // retired declaration, whose version the candidate may no longer list.
      const { fields } = contract.models[name]!;
      for (const field of ['createdAt', 'updatedAt']) {
        if (!Object.hasOwn(fields, field)) {
          return `Subscription ${actorName} requires ${name}.${field}`;
        }
      }
      const table = name.toLowerCase();
      if (subscribedTables.has(table)) {
        return `Duplicate subscribed model ${name}`;
      }
      if (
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
        return `Subscription ${actorName} requires its generated System grant`;
      }
      subscribedTables.add(table);
      writers.set(name, command);
    }
  }
  for (const name of Object.keys(release.models)) {
    const version = release.models[name]!;
    const model = models[name]?.[version];
    if (model?.modelName !== name || model.version !== version) {
      return `Release ${release.name}@${release.version} refers to missing model ${name}@${version}`;
    }
    if (writers.has(name)) continue;
    if (subscribedTables.has(name.toLowerCase())) {
      return `Subscribed model ${name} cannot be owned by the consuming release`;
    }
    const checked = checkOwnedReferences(model, subscribedTables);
    if (checked !== true) return checked;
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
        subscribedTables.has(operation.model.modelName.toLowerCase()) &&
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
          'model' in operation &&
          subscribedTables.has(operation.model.modelName.toLowerCase()),
      )
    ) {
      return 'Subscribed models are read-only';
    }
  }
  const publishers = checkSubscriptionPublishers(actors, name =>
    writers.has(name),
  );
  return publishers === true ? writers : publishers;
}
