import { encodeShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { checkSubscriptionPublishers } from '../actor/isSubscriptionActor.ts';
import type { IAggregateSpec } from '../aggregate/AggregateSpecSchema.ts';
import { ContractSpecSchema } from '../contracts/ContractSpecSchema.ts';
import {
  projectSubscriptionOperationsJsonSchema,
  subscriptionOperationNames,
} from '../contracts/operationSchema.ts';
import { normalizeReadField } from '../contracts/readProjection.ts';
import { checkOwnedReferences } from '../models/checkOwnedReferences.ts';
import {
  aggregatePublisherSubscriptionPayloadShapes,
  isPrivateSubscriptionCommandName,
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

/** Each subscribed model belongs to one subscription and its three private contracts. */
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
  const subscriptions = release.subscriptions ?? {};
  for (const actorName of Object.keys(subscriptions)) {
    const subscription = subscriptions[actorName]!;
    const contract = subscription.contracts.startSubscription;
    const projectedModels = new Set(Object.keys(contract.models));
    if (
      projectedModels.size === 0 ||
      contract.operations.some(
        operation =>
          !('model' in operation) ||
          !projectedModels.has(operation.model.modelName) ||
          operation.model.version !== release.models[operation.model.modelName],
      )
    ) {
      return `Subscription ${actorName} requires its exact model operations`;
    }
    const subscriptionModels: IModelSpec[] = [];
    for (const name of projectedModels) {
      const version = release.models[name];
      const model = version === undefined ? undefined : models[name]?.[version];
      const { abbreviation, fields } = contract.models[name]!;
      if (!model || model.abbreviation !== abbreviation) {
        return `Subscription ${actorName} requires model ${name}`;
      }
      const expected = ['id', 'createdAt', 'updatedAt', ...model.attributes];
      for (const field of expected) {
        const descriptor = model.propertiesShape[field];
        if (
          descriptor === undefined ||
          !isEqual(
            fields[field],
            normalizeReadField(descriptor, projectedModels),
          )
        ) {
          return `Subscription ${actorName} requires ${name}.${field}`;
        }
      }
      if (Object.keys(fields).length !== expected.length) {
        return `Subscription ${actorName} requires exactly the exposed fields of ${name}`;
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
          subscriptionOperationNames,
        )
      ) {
        return `Subscription ${actorName} requires its exact model operations`;
      }
      subscriptionModels.push(model);
      subscribedTables.add(table);
      writers.set(name, actorName);
    }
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
    // Equal documents can still describe the wrong models. Verify the expected
    // projection before the portable declaration becomes an immutable release fact.
    if (
      !isEqual(
        contract.operationsJsonSchema,
        projectSubscriptionOperationsJsonSchema(subscriptionModels),
      )
    ) {
      return `Subscription ${actorName} requires its exact operation schema`;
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
    const version = release.contracts[command];
    const contract =
      version === undefined ? undefined : contracts[command]?.[version];
    for (const operation of contract?.operations ?? []) {
      if (
        'model' in operation &&
        subscribedTables.has(operation.model.modelName.toLowerCase())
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
