import { encodeShape } from '@zerospin/shapes';
import { mapValues } from 'es-toolkit';

import type { IAgentReleaseSpec } from '../agent/AgentReleaseSpecSchema.ts';
import type { IScheduleBindings } from '../agent/types.ts';
import type { IAggregateSpec } from '../aggregate/AggregateSpecSchema.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import { projectOperationSpecs } from '../contracts/operationSchema.ts';
import {
  normalizeReadField,
  readProjectionRequirement,
} from '../contracts/readProjection.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import { visibleModels } from '../models/selectionModels.ts';
import type { IServiceSpec } from '../service/ServiceSpecSchema.ts';
import type { IAnyServiceRelease } from '../service/types.ts';
import { projectSortedRecord } from '../system/project/projectSortedRecord.ts';

import { executionContracts } from './executionContracts.ts';
import { makeContractSpec } from './makeContractSpec.ts';

type IAggregateSpecDeclaration = Pick<
  IAnyAggregateRelease,
  | 'api'
  | 'name'
  | 'version'
  | 'deprecatedContracts'
  | 'endSupport'
  | 'branchFrom'
  | 'rebuildFrom'
  | 'models'
  | 'subscriptions'
  | 'aggregateApiGrants'
  | 'actors'
  | 'external'
  | 'extensions'
  | 'scheduled'
  | 'selectionContracts'
> & { readonly contracts: IAnyContracts };

type IServiceSpecDeclaration = Pick<
  IAnyServiceRelease,
  | 'api'
  | 'name'
  | 'version'
  | 'deprecatedContracts'
  | 'endSupport'
  | 'branchFrom'
  | 'rebuildFrom'
  | 'models'
  | 'subscriptions'
  | 'aggregateApiGrants'
  | 'actors'
  | 'external'
  | 'extensions'
  | 'scheduled'
  | 'selectionContracts'
> & { readonly contracts: IAnyContracts };

type IAgentSpecDeclaration = {
  agentName: string;
  agentVersion: number;
  commandSchedules: IScheduleBindings;
};

function projectSubscriptionContracts(
  contracts:
    | IAnyAggregateRelease['subscriptions'][string]['contracts']
    | IAnyServiceRelease['subscriptions'][string]['contracts'],
) {
  return {
    startSubscription: makeContractSpec(contracts.startSubscription),
    applySubscriptionDelta: makeContractSpec(contracts.applySubscriptionDelta),
    endSubscription: makeContractSpec(contracts.endSubscription),
  };
}

/** Compile portable owner facts after native declaration validation. */
export function makeAggregateSpec(
  release: IAggregateSpecDeclaration,
): IAggregateSpec {
  const subscriptions = projectSortedRecord(release.subscriptions, source => ({
    serviceName: source.service.name,
    serviceVersion: source.version,
    actorName: source.actor.name,
    actorVersion: source.actor.version,
    contracts: projectSubscriptionContracts(source.contracts),
  }));
  return {
    ...(Object.keys(subscriptions).length ? { subscriptions } : {}),
    ...projectReleaseApi(release),
    ...projectContractStatus(release),
    name: release.name,
    version: release.version,
    ...(release.branchFrom === undefined
      ? {}
      : { branchFrom: release.branchFrom.version }),
    ...(release.rebuildFrom === undefined
      ? {}
      : { rebuildFrom: release.rebuildFrom.version }),
    models: projectSortedRecord(visibleModels(release), model => model.version),
    contracts: projectSortedRecord(
      executionContracts(release),
      contract => contract.version,
    ),
    trustedContracts: projectSortedRecord(
      release.contracts,
      contract => contract.version,
    ),
    external: projectSortedRecord(
      release.external,
      contract => contract.version,
    ),
    actors: projectSortedRecord(release.actors, actor => actor.version),
    ...projectExtensions(release.extensions),
  };
}

export function makeServiceSpec(
  release: IServiceSpecDeclaration,
): IServiceSpec {
  const subscriptions = projectSortedRecord(release.subscriptions, source => ({
    aggregateName: source.aggregate.name,
    aggregateVersion: source.version,
    actorName: source.actor.name,
    actorVersion: source.actor.version,
    contracts: projectSubscriptionContracts(source.contracts),
  }));
  return {
    ...(Object.keys(subscriptions).length ? { subscriptions } : {}),
    ...projectReleaseApi(release),
    ...projectContractStatus(release),
    name: release.name,
    version: release.version,
    ...(release.branchFrom === undefined
      ? {}
      : { branchFrom: release.branchFrom.version }),
    ...(release.rebuildFrom === undefined
      ? {}
      : { rebuildFrom: release.rebuildFrom.version }),
    models: projectSortedRecord(visibleModels(release), model => model.version),
    contracts: projectSortedRecord(
      executionContracts(release),
      contract => contract.version,
    ),
    trustedContracts: projectSortedRecord(
      release.contracts,
      contract => contract.version,
    ),
    external: projectSortedRecord(
      release.external,
      contract => contract.version,
    ),
    actors: projectSortedRecord(release.actors, actor => actor.version),
    ...projectExtensions(release.extensions),
  };
}

function projectContractStatus(
  release: IAggregateSpecDeclaration | IServiceSpecDeclaration,
) {
  return {
    ...(release.deprecatedContracts.length
      ? { deprecatedContracts: release.deprecatedContracts.toSorted() }
      : {}),
    ...(release.endSupport.length
      ? { endSupport: release.endSupport.toSorted() }
      : {}),
  };
}

function projectReleaseApi(
  release: IAggregateSpecDeclaration | IServiceSpecDeclaration,
) {
  const apiMethods = Object.keys(release.api).sort();
  const aggregateApiGrants = release.aggregateApiGrants
    ?.map(grant => {
      const methods: [string, ...string[]] = [...grant.methods];
      return { ...grant, methods: methods.sort() };
    })
    .sort(
      (a, b) =>
        a.aggregateName.localeCompare(b.aggregateName) ||
        a.aggregateVersion - b.aggregateVersion ||
        JSON.stringify(a.methods).localeCompare(JSON.stringify(b.methods)),
    );
  return {
    ...(apiMethods.length ? { apiMethods } : {}),
    ...(aggregateApiGrants?.length ? { aggregateApiGrants } : {}),
  };
}

export function makeAgentReleaseSpec(
  agent: IAgentSpecDeclaration,
  ownerReleaseVersion: number,
): IAgentReleaseSpec {
  return {
    name: agent.agentName,
    agentVersion: agent.agentVersion,
    ownerReleaseVersion,
    commandSchedules: projectSortedRecord(
      agent.commandSchedules,
      ({ contract, model, fields }) => ({
        contractVersion: contract.version,
        modelName: model.modelName,
        modelVersion: model.version,
        fields: [...fields].sort(),
      }),
    ),
  };
}

function projectExtensions(
  extensions: Readonly<
    Record<
      string,
      | IAnyServiceRelease['extensions'][string]
      | IAnyAggregateRelease['extensions'][string]
    >
  >,
) {
  return Object.keys(extensions).length === 0
    ? {}
    : {
        extensions: projectSortedRecord(extensions, extension => {
          const projectedModels = new Set(Object.keys(extension.models));
          return {
            sourceVersion: extension.source.version,
            models: projectSortedRecord(extension.models, projection => {
              const requirement = readProjectionRequirement(projection);
              return {
                abbreviation: requirement.abbreviation,
                fields: mapValues(encodeShape(requirement.shape), field =>
                  normalizeReadField(field, projectedModels),
                ),
              };
            }),
            ...projectOperationSpecs(extension.operations),
          };
        }),
      };
}
