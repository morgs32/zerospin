import { mapValues } from 'es-toolkit';

import type { IOperationDefinitions } from '../contracts/operationDefinition.ts';
import { getOperationLeaves } from '../contracts/operationSchema.ts';
import { assertReadProjection } from '../contracts/readProjection.ts';
import type { IAnyContracts, IContractRelease } from '../contracts/types.ts';
import type { IIdentityBindings } from '../identity/IdentityBindingsSchema.ts';
import {
  protectedKeys,
  type IIdentityShape,
} from '../identity/makeIdentity.ts';
import type { IAnyModels } from '../models/types.ts';

/** Read requirements are projected; mutation permission remains exact. */
export function validateContractModels(props: {
  entry: IContractRelease;
  models: IAnyModels;
  context: string;
}): void {
  const { entry: contract, models, context } = props;
  const mutationModels = getOperationLeaves(contract.operations).flatMap(leaf =>
    'model' in leaf ? [leaf.model] : [],
  );
  const projectedModels = new Set(Object.keys(contract.models));
  mapValues(contract.models, (projection, name) =>
    assertReadProjection({
      projection,
      projectedModels,
      model: models[name],
      context,
    }),
  );
  for (const model of mutationModels) {
    if (models[model.modelName] !== model) {
      throw new Error(
        `${context} contract ${contract.commandName} model ${model.modelName}@${model.version} must belong to its database`,
      );
    }
  }
}

/** Deferred work requires the exact external contract in the emitting release. */
export function validateContractExternalOperations(props: {
  contracts: IAnyContracts;
  external: IAnyContracts;
  extensions: Readonly<Record<string, { operations: IOperationDefinitions }>>;
  context: string;
}): void {
  const { contracts, external, extensions, context } = props;
  for (const contract of [
    ...Object.values(contracts),
    ...Object.values(extensions),
  ]) {
    for (const leaf of getOperationLeaves(contract.operations)) {
      if (leaf.operationName !== 'external') continue;
      const implementation = external[leaf.contractName];
      if (
        implementation === undefined ||
        implementation.version !== leaf.contractVersion ||
        implementation.external?.definition.externalOperation !== leaf
      ) {
        throw new Error(
          `${context} async contract ${leaf.contractName}@${leaf.contractVersion} must be its exact local external contract`,
        );
      }
    }
  }
}

/** Check projected reads, and exact mutation models of public Actor contracts. */
export function validateActorContracts(props: {
  actorName: string;
  exposedModels: IAnyModels;
  selections: Readonly<Record<string, unknown>>;
  contracts: IAnyContracts;
  identityBindings: IIdentityBindings | undefined;
}): void {
  const { actorName, exposedModels, selections, contracts, identityBindings } =
    props;
  mapValues(contracts, (contract, contractName) => {
    if (contractName !== contract.commandName) {
      throw new Error(
        `Actor contract key ${contractName} must match ${contract.commandName}`,
      );
    }
    if (
      contract.continues !== undefined ||
      contract.agentResource !== undefined ||
      contract.external !== undefined
    ) {
      throw new Error(
        `Actor ${actorName} contract ${contractName} must be ordinary`,
      );
    }
    for (const name of [
      ...Object.keys(contract.models),
      ...getOperationLeaves(contract.operations).flatMap(operation =>
        'model' in operation ? [operation.model.modelName] : [],
      ),
    ]) {
      if (!Object.hasOwn(selections, name)) {
        throw new Error(
          `Actor ${actorName} contract ${contractName} requires selection ${name}`,
        );
      }
    }
    validateContractModels({
      entry: contract,
      models: exposedModels,
      context: `Actor ${actorName}`,
    });
    if (
      !identityBindings?.[contractName] &&
      protectedKeys(contract.payload).length
    ) {
      throw new Error(
        `Actor ${actorName} contract ${contractName} requires protected identity bindings`,
      );
    }
  });
}

/** Only a shared reference proves that two equally shaped fields mean the same thing. */
export function compileIdentityBindings(props: {
  actorName: string;
  contracts: IAnyContracts;
  historicalContracts?: IAnyContracts;
  identity: IIdentityShape;
}): IIdentityBindings {
  const { actorName, contracts, historicalContracts, identity } = props;
  const sources = Object.keys(identity);
  const grants: Record<string, IIdentityBindings[string]> = Object.create(null);
  mapValues({ ...historicalContracts, ...contracts }, (contract, name) => {
    const keys = protectedKeys(contract.payload);
    if (!keys.length) return;
    const bindings: Record<string, string> = Object.create(null);
    for (const key of keys) {
      const matches = sources.filter(
        source => identity[source] === contract.payload[key],
      );
      const [source] = matches;
      if (source === undefined || matches.length !== 1) {
        // An owner release can end support while the Actor keeps other grants.
        if (!Object.hasOwn(contracts, name)) return;
        throw new Error(
          `Actor ${actorName} contract ${name}@${contract.version} field ${key} requires exactly one identity source`,
        );
      }
      bindings[key] = source;
    }
    grants[name] = Object.freeze({
      contractVersion: contract.version,
      identityBindings: Object.freeze({ ...bindings }),
    });
  });
  return Object.freeze({ ...grants });
}
