import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { assertClaimsRequirements } from '../aggregateActor/make/constructAggregateActorRelease/assertClaimsRequirements/assertClaimsRequirements.ts';
import { getOperationLeaves } from '../contracts/operationSchema.ts';
import { assertReadProjection } from '../contracts/readProjection.ts';
import type { IAnyContracts, IContractRelease } from '../contracts/types.ts';
import type { IIdentityBindings } from '../identity/IdentityBindingsSchema.ts';
import {
  protectedKeys,
  type IIdentityShape,
} from '../identity/makeIdentity.ts';
import type { IClaimsSchema } from '../identity/types.ts';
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
  context: string;
}): void {
  const { contracts, context } = props;
  mapValues(contracts, contract => {
    for (const leaf of getOperationLeaves(contract.operations)) {
      if (leaf.operationName !== 'external') continue;
      const implementation = contracts[leaf.contractName];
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
  });
}

/** Check projected reads, exact mutation models and claims of public Actor contracts. */
export function validateActorContracts(props: {
  actorName: string;
  exposedModels: IAnyModels;
  selections: Readonly<Record<string, unknown>>;
  contracts: IAnyContracts;
  claimsSchema: IClaimsSchema | undefined;
  identityBindings: IIdentityBindings | undefined;
}): void {
  const {
    actorName,
    exposedModels,
    selections,
    contracts,
    claimsSchema,
    identityBindings,
  } = props;
  mapValues(contracts, (contract, contractName) => {
    if (contractName !== contract.commandName) {
      throw new Error(
        `Actor contract key ${contractName} must match ${contract.commandName}`,
      );
    }
    if (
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
      actorName !== 'system' &&
      !identityBindings?.[contractName] &&
      protectedKeys(contract.payload).length
    ) {
      throw new Error(
        `Actor ${actorName} contract ${contractName} requires an authenticated identity`,
      );
    }
    if (contract.claims !== undefined) {
      assertClaimsRequirements(
        claimsSchema ?? Schema.Struct({}),
        contract.claims,
      );
    }
  });
}

/** Only a shared reference proves that two equally shaped fields mean the same thing. */
export function compileIdentityBindings(props: {
  actorName: string;
  contracts: IAnyContracts;
  identity: IIdentityShape;
}): IIdentityBindings {
  const { actorName, contracts, identity } = props;
  const sources = Object.keys(identity);
  const grants: Record<string, IIdentityBindings[string]> = Object.create(null);
  mapValues(contracts, (contract, name) => {
    const keys = protectedKeys(contract.payload);
    if (!keys.length) return;
    const bindings: Record<string, string> = Object.create(null);
    for (const key of keys) {
      const matches = sources.filter(
        source => identity[source] === contract.payload[key],
      );
      const [source] = matches;
      if (source === undefined || matches.length !== 1) {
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
