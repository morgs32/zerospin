import { mapValues } from 'es-toolkit';

import type { IContractSpec } from '../contracts/types.ts';
import { getFreshOperationContractNames } from '../declaration/ReleaseSpecSchemas.ts';

import type { IOwnerRelease } from './ownerReleaseDeployment.ts';
import {
  getAggregateSelectionConsumers,
  getServiceSelectionConsumers,
} from './selectionSubscriptions.ts';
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
  // Retain every declared delivery dependency, including an inactive subscription.
  const subscribers =
    'aggregateName' in source
      ? getAggregateSelectionConsumers(spec, source).map(
          ({ actorName, serviceName, serviceVersion }) => ({
            actorName,
            release: { serviceName, serviceVersion },
          }),
        )
      : getServiceSelectionConsumers(spec, source).map(
          ({ actorName, aggregateName, aggregateVersion }) => ({
            actorName,
            release: { aggregateName, aggregateVersion },
          }),
        );
  for (const { actorName, release } of subscribers) {
    const { declared: consumer } = getDeclaredOwnerRelease(spec, release);
    const subscription = consumer.subscriptions?.[actorName];
    if (!subscription) {
      throw new Error('Unregistered subscription in SystemSpec');
    }
    for (const contract of Object.values(subscription.contracts)) {
      dependencies.push({
        caller: actorName,
        binding: 'command',
        release,
        contractName: contract.commandName,
        contractVersion: contract.version,
      });
    }
  }
  const actors = Object.values(
    mapValues(
      declared.actors,
      (actorVersion, actorName) =>
        owner.actorVersions[actorName]![actorVersion]!,
    ),
  );
  for (const actor of actors) {
    if (!actor.authorize) continue;
    mapValues(actor.authorize.aggregateApis, (release, alias) => {
      const { declared: provider } = getDeclaredOwnerRelease(spec, release);
      for (const method of provider.apiMethods!) {
        dependencies.push({
          caller: `${actor.name}.authorize.${alias}`,
          binding: 'read',
          release,
          method,
        });
      }
    });
  }
  function addCommandOperations(
    caller: string,
    binding: 'extension' | 'command',
    operations: IContractSpec['commandOperations'],
  ) {
    for (const op of Object.values(operations)) {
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
  const fresh = getFreshOperationContractNames(
    declared,
    owner.contractVersions,
    actors,
  );
  for (const caller of fresh) {
    const contractVersion = declared.contracts[caller]!;
    const contract = owner.contractVersions[caller]![contractVersion]!;
    addCommandOperations(caller, 'command', contract.commandOperations);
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
  }
  mapValues(declared.extensions ?? {}, (extension, caller) =>
    addCommandOperations(caller, 'extension', extension.commandOperations),
  );
  return dependencies;
}
