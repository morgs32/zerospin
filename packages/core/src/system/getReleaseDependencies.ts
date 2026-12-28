import { mapValues } from 'es-toolkit';

import type { IContractSpec } from '../contracts/types.ts';
import { selectionCommandName } from '../models/importAggregateSelection.ts';

import type { IOwnerRelease } from './ownerReleaseDeployment.ts';
import { getAggregateSelectionConsumers } from './selectionSubscriptions.ts';
import type { ISystemSpec } from './types.ts';

export type IReleaseDependency =
  | {
      readonly caller: string;
      readonly binding: 'command' | 'extension';
      readonly release: IOwnerRelease;
      readonly contractName: string;
      readonly contractVersion: number;
    }
  | {
      readonly caller?: string;
      readonly binding: 'read';
      readonly release: IOwnerRelease;
      readonly method: string;
    };

export function getDeclaredOwnerRelease(
  spec: ISystemSpec,
  source: IOwnerRelease,
) {
  const owner =
    'aggregateName' in source
      ? spec.aggregates[source.aggregateName]
      : spec.services[source.serviceName];
  const version =
    'aggregateName' in source ? source.aggregateVersion : source.serviceVersion;
  const declared = owner?.releases[version];
  if (!owner || !declared) {
    throw new Error('Unregistered release in SystemSpec');
  }
  return { owner, declared };
}

/** Enumerate bindings of one executable release from its accepted SystemSpec. */
export function getReleaseDependencies(
  spec: ISystemSpec,
  source: IOwnerRelease,
): IReleaseDependency[] {
  const { owner, declared } = getDeclaredOwnerRelease(spec, source);
  const dependencies: IReleaseDependency[] = [];
  for (const {
    aggregateName,
    aggregateVersion,
    methods,
  } of declared.aggregateApiGrants ?? []) {
    for (const method of methods) {
      dependencies.push({
        binding: 'read',
        release: { aggregateName, aggregateVersion },
        method,
      });
    }
  }
  // Even with no pending changes, the next write can reach every subscriber.
  if ('aggregateName' in source) {
    for (const {
      actorName,
      actorVersion,
      serviceName,
      serviceVersion,
      namespace,
    } of getAggregateSelectionConsumers(spec, source)) {
      const publication =
        owner.actorVersions[actorName]?.[actorVersion]?.publication;
      const release = { serviceName, serviceVersion };
      const { declared: service } = getDeclaredOwnerRelease(spec, release);
      for (const modelName of Object.keys(publication?.exposedModels ?? {})) {
        const contractName = selectionCommandName(modelName);
        dependencies.push({
          caller: `${actorName}.${namespace}`,
          binding: 'command',
          release,
          contractName,
          contractVersion: service.contracts[contractName]!,
        });
      }
    }
  }
  mapValues(declared.actors, (actorVersion, actorName) => {
    const actor = owner.actorVersions[actorName]![actorVersion]!;
    if (!actor.authorize) return;
    mapValues(actor.authorize.aggregateApis, (release, alias) => {
      const { declared: provider } = getDeclaredOwnerRelease(spec, release);
      for (const method of provider.apiMethods!) {
        dependencies.push({
          caller: `${actorName}.authorize.${alias}`,
          binding: 'read',
          release,
          method,
        });
      }
    });
  });
  function addCommandOperations(
    caller: string,
    binding: 'extension' | 'command',
    operations: IContractSpec['operations'],
  ) {
    for (const op of operations) {
      if (op.operationName !== 'command') continue;
      const release =
        op.family === 'service'
          ? {
              serviceName: op.destinationName,
              serviceVersion: op.destinationVersion,
            }
          : {
              aggregateName: op.destinationName,
              aggregateVersion: op.destinationVersion,
            };
      dependencies.push({
        caller,
        binding,
        release,
        contractName: op.contractName,
        contractVersion: op.contractVersion,
      });
    }
  }
  mapValues(declared.contracts, (contractVersion, caller) => {
    const contract = owner.contractVersions[caller]![contractVersion]!;
    addCommandOperations(caller, 'command', contract.operations);
    mapValues(
      contract.external?.serviceApis ?? {},
      ({ serviceName, serviceVersion, methods }) => {
        for (const method of methods) {
          dependencies.push({
            caller,
            binding: 'read',
            release: { serviceName, serviceVersion },
            method,
          });
        }
      },
    );
  });
  mapValues(declared.extensions ?? {}, (extension, caller) =>
    addCommandOperations(caller, 'extension', extension.operations),
  );
  return dependencies;
}
