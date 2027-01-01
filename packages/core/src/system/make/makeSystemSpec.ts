import { isEqual, mapValues } from 'es-toolkit';

import type {
  IAggregateAgentRelease,
  IServiceAgentRelease,
} from '../../agent/types.ts';
import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import { isContractFinalized } from '../../contracts/make/constructContractRelease.ts';
import { getOperationLeaves } from '../../contracts/operationSchema.ts';
import type { IContractRelease, IContractSpec } from '../../contracts/types.ts';
import { releaseContractDefinitions } from '../../declaration/executionContracts.ts';
import { makeActorSpec } from '../../declaration/makeActorSpec.ts';
import { makeContractSpec } from '../../declaration/makeContractSpec.ts';
import {
  makeAgentReleaseSpec,
  makeAggregateSpec,
  makeServiceSpec,
} from '../../declaration/makeReleaseSpecs.ts';
import type { IActorSpec } from '../../declaration/ReleaseSpecSchemas.ts';
import { visibleModels } from '../../models/selectionModels.ts';
import type { IModel, IModelSpec } from '../../models/types.ts';
import type { IAnyServiceRelease } from '../../service/types.ts';
import { hashSystemSpec } from '../hashSystemSpec.ts';
import { projectModelSpec } from '../project/projectModelSpec.ts';
import { projectSortedRecord } from '../project/projectSortedRecord.ts';
import type { ISystem, ISystemSpec } from '../types.ts';

/** One owner-scoped version identity retains exactly one complete declaration. */
function registerVersion<VALUE>(
  registry: Record<string, Record<number, VALUE>>,
  name: string,
  version: number,
  value: VALUE,
  context: string,
) {
  const versions = registry[name] ?? {};
  const previous = versions[version];
  if (previous !== undefined && !isEqual(previous, value)) {
    throw new Error(`Conflicting ${context} ${name}@${version} in SystemSpec`);
  }
  versions[version] = value;
  registry[name] = versions;
}

/** Portable registries use ordinary JSON objects across RPC boundaries. */
function projectVersionRegistry<VALUE>(
  registry: Readonly<Record<string, Readonly<Record<number, VALUE>>>>,
) {
  return projectSortedRecord(registry, versions =>
    projectSortedRecord(versions, value => value),
  );
}

/** Retain all finalized codec lineage, including versions omitted from current grants. */
function collectContracts(
  releases: Readonly<Record<number, IAnyAggregateRelease | IAnyServiceRelease>>,
) {
  const pending = Object.values(releases).flatMap(release => [
    ...releaseContractDefinitions(release),
  ]);
  const visited = new Set<IContractRelease>();
  while (pending.length > 0) {
    const contract = pending.pop();
    if (contract === undefined || visited.has(contract)) continue;
    if (!isContractFinalized(contract)) {
      throw new Error(
        'SystemSpec requires contract lineage finalized by makeSystem',
      );
    }
    visited.add(contract);
    if (contract.previous !== undefined) pending.push(contract.previous);
    if (contract.next !== undefined) pending.push(contract.next);
  }
  return visited;
}

export function projectModelAndContractVersions(
  models: readonly IModel[],
  contracts: Iterable<IContractRelease>,
) {
  const modelVersions: Record<
    string,
    Record<number, IModelSpec>
  > = Object.create(null);
  const contractVersions: Record<
    string,
    Record<number, IContractSpec>
  > = Object.create(null);
  function registerModel(model: IModel) {
    registerVersion(
      modelVersions,
      model.modelName,
      model.version,
      projectModelSpec(model),
      'model',
    );
  }
  for (const model of models) registerModel(model);
  for (const contract of contracts) {
    for (const operation of getOperationLeaves(contract.operations)) {
      if ('model' in operation) registerModel(operation.model);
    }
    registerVersion(
      contractVersions,
      contract.commandName,
      contract.version,
      makeContractSpec(contract),
      'contract',
    );
  }
  return {
    modelVersions: projectVersionRegistry(modelVersions),
    contractVersions: projectVersionRegistry(contractVersions),
  };
}

function compileOwnerFacts<
  AGENT extends IAggregateAgentRelease | IServiceAgentRelease,
>(
  releases: Readonly<Record<number, IAnyAggregateRelease | IAnyServiceRelease>>,
  agents: Readonly<Record<string, AGENT>> | undefined,
  ownerVersion: (agent: AGENT) => number,
) {
  const actorVersions: Record<
    string,
    Record<number, IActorSpec>
  > = Object.create(null);
  mapValues(releases, release =>
    mapValues(release.actors, actor =>
      registerVersion(
        actorVersions,
        actor.name,
        actor.version,
        makeActorSpec(actor),
        'Actor',
      ),
    ),
  );
  return {
    ...projectModelAndContractVersions(
      Object.values(releases).flatMap(release =>
        Object.values(visibleModels(release)),
      ),
      collectContracts(releases),
    ),
    actorVersions: projectVersionRegistry(actorVersions),
    agentVersions: projectSortedRecord(agents ?? {}, agent => ({
      [agent.agentVersion]: makeAgentReleaseSpec(agent, ownerVersion(agent)),
    })),
  };
}

/** Only owners with an installation participate in Agent deployment. */
function projectAgentInstallations<AGENT, INSTALLATION>(
  owners: Readonly<
    Record<string, { agents?: Readonly<Record<string, AGENT>> }>
  >,
  project: (agent: AGENT) => INSTALLATION,
) {
  const installations: Record<
    string,
    Record<string, INSTALLATION>
  > = Object.create(null);
  mapValues(owners, ({ agents }, name) => {
    if (agents && Object.keys(agents).length > 0) {
      installations[name] = projectSortedRecord(agents, project);
    }
  });
  return projectSortedRecord(installations, nodes => nodes);
}

export function makeSystemSpec(props: { system: ISystem }): ISystemSpec {
  const { system } = props;
  const body = {
    systemName: system.name,
    aggregateAgents: projectAgentInstallations(system.aggregates, agent => ({
      agentVersion: agent.agentVersion,
      aggregateVersion: agent.aggregateVersion,
    })),
    serviceAgents: projectAgentInstallations(system.services, agent => ({
      agentVersion: agent.agentVersion,
      serviceVersion: agent.serviceVersion,
    })),
    aggregates: projectSortedRecord(
      system.aggregates,
      ({ releases, agents, scheduleDispatchers }) => ({
        ...(scheduleDispatchers
          ? {
              scheduleDispatchers: projectSortedRecord(
                scheduleDispatchers,
                version => version,
              ),
            }
          : {}),
        releases: projectSortedRecord(releases, makeAggregateSpec),
        ...compileOwnerFacts(releases, agents, agent => agent.aggregateVersion),
      }),
    ),
    services: projectSortedRecord(
      system.services,
      ({ releases, agents, scheduleDispatchers }) => ({
        ...(scheduleDispatchers
          ? {
              scheduleDispatchers: projectSortedRecord(
                scheduleDispatchers,
                version => version,
              ),
            }
          : {}),
        releases: projectSortedRecord(releases, makeServiceSpec),
        ...compileOwnerFacts(releases, agents, agent => agent.serviceVersion),
      }),
    ),
  };
  return { ...body, hash: hashSystemSpec(body) };
}
