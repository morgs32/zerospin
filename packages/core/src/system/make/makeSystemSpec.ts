import { isEqual, mapValues } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import { isContractFinalized } from '../../contracts/make/constructContractRelease.ts';
import { getOperationLeaves } from '../../contracts/operationSchema.ts';
import type { IContractRelease, IContractSpec } from '../../contracts/types.ts';
import { releaseContractDefinitions } from '../../declaration/executionContracts.ts';
import { makeActorSpec } from '../../declaration/makeActorSpec.ts';
import { makeContractSpec } from '../../declaration/makeContractSpec.ts';
import {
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

function compileOwnerFacts(
  releases: Readonly<Record<number, IAnyAggregateRelease | IAnyServiceRelease>>,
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
  };
}

export function makeSystemSpec(props: { system: ISystem }): ISystemSpec {
  const { system } = props;
  const body = {
    systemName: system.name,
    externalServiceReadProtocol: 1 as const,
    aggregates: projectSortedRecord(
      system.aggregates,
      ({ releases, scheduleDispatcher, retiredReleases }) => ({
        ...(scheduleDispatcher === undefined ? {} : { scheduleDispatcher }),
        releases: projectSortedRecord(releases, release => ({
          ...makeAggregateSpec(release),
          ...(retiredReleases?.includes(release.version)
            ? { retired: true as const }
            : {}),
        })),
        ...compileOwnerFacts(releases),
      }),
    ),
    services: projectSortedRecord(
      system.services,
      ({ releases, scheduleDispatcher, retiredReleases }) => ({
        ...(scheduleDispatcher === undefined ? {} : { scheduleDispatcher }),
        releases: projectSortedRecord(releases, release => ({
          ...makeServiceSpec(release),
          ...(retiredReleases?.includes(release.version)
            ? { retired: true as const }
            : {}),
        })),
        ...compileOwnerFacts(releases),
      }),
    ),
  };
  return { ...body, hash: hashSystemSpec(body) };
}
