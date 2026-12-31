import { encodeShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { checkSubscriptionPublishers } from '../actor/isSubscriptionActor.ts';
import type { IAggregateSpec } from '../aggregate/AggregateSpecSchema.ts';
import { ContractSpecSchema } from '../contracts/ContractSpecSchema.ts';
import { checkOwnedReferences } from '../models/checkOwnedReferences.ts';
import {
  aggregatePublisherSubscriptionPayloadShapes,
  isPrivateSubscriptionCommandName,
  isSelectionCommand,
  selectionCommandName,
  selectionCommandPayload,
  servicePublisherSubscriptionPayloadShapes,
} from '../models/selectionInput.ts';
import type { IModelSpec } from '../models/types.ts';
import type { IServiceSpec } from '../service/ServiceSpecSchema.ts';

import type { IActorSpec } from './ReleaseSpecSchemas.ts';

export const SubscriptionContractsSpecSchema = Schema.Struct({
  startSubscription: ContractSpecSchema,
  applySubscriptionDelta: ContractSpecSchema,
  endSubscription: ContractSpecSchema,
}).check(
  Schema.makeFilter(contracts => {
    for (const name of Object.keys(contracts)) {
      if (!isPrivateSubscriptionCommandName(name)) return false;
      const contract = contracts[name];
      if (
        contract.commandName !== name ||
        contract.version !== 1 ||
        contract.continues !== undefined ||
        contract.external !== undefined ||
        contract.agentResource !== undefined ||
        contract.protectedKeys !== undefined ||
        contract.resultJsonSchema !== null ||
        contract.failureJsonSchema !== null ||
        Object.keys(contract.commandOperations).length > 0
      ) {
        return `Invalid private subscription contract ${name}`;
      }
    }
    return true;
  }),
);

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

/** Each subscribed model has exactly one writer, its generated internal command. */
export function checkSubscriptionGrants(
  release: IServiceSpec | IAggregateSpec,
  actors: readonly IActorSpec[],
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
  models: Readonly<Record<string, Readonly<Record<number, IModelSpec>>>>,
) {
  const writers = new Map<string, string>();
  // SQLite resolves table names case-insensitively even for quoted identifiers.
  const subscribedTables = new Set<string>();
  const selectionCommands = new Set<string>();
  const subscriptions = release.subscriptions ?? {};
  for (const actorName of Object.keys(subscriptions)) {
    const command = selectionCommandName(actorName);
    selectionCommands.add(command);
    const version = release.contracts[command];
    const contract =
      version === undefined ? undefined : contracts[command]?.[version];
    if (
      version === undefined ||
      version > release.version ||
      Object.hasOwn(release.trustedContracts, command) ||
      release.extensions?.[command] ||
      !contract ||
      contract.continues !== undefined ||
      contract.external !== undefined ||
      contract.agentResource !== undefined ||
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
      return `Subscription ${actorName} requires its generated internal command`;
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
        return `Subscription ${actorName} requires its generated internal command`;
      }
      subscribedTables.add(table);
      writers.set(name, command);
    }
    const subscription = subscriptions[actorName]!;
    const payloads =
      'aggregateName' in subscription
        ? aggregatePublisherSubscriptionPayloadShapes
        : servicePublisherSubscriptionPayloadShapes;
    for (const name of Object.keys(subscription.contracts)) {
      if (!isPrivateSubscriptionCommandName(name)) {
        return `Invalid private subscription contract ${name}`;
      }
      const implementation = subscription.contracts[name];
      if (!isEqual(implementation.payloadShape, encodeShape(payloads[name]))) {
        return `Invalid payload for subscription ${actorName}.${name}`;
      }
      for (const name of Object.keys(implementation.models)) {
        const { fields } = implementation.models[name]!;
        for (const field of ['createdAt', 'updatedAt']) {
          if (!Object.hasOwn(fields, field)) {
            return `Subscription ${actorName} requires ${name}.${field}`;
          }
        }
      }
      if (
        !isEqual(implementation.models, contract.models) ||
        !isEqual(implementation.operations, contract.operations) ||
        !isEqual(
          implementation.operationsJsonSchema,
          contract.operationsJsonSchema,
        )
      ) {
        return `Subscription ${actorName} private contracts must use its exact models and operations`;
      }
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
    if (isSelectionCommand(command) && !selectionCommands.has(command)) {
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
  const extensions = release.extensions ?? {};
  for (const command of Object.keys(extensions)) {
    if (isPrivateSubscriptionCommandName(command)) {
      return `Subscription reserves command ${command}`;
    }
    const extension = extensions[command]!;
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
