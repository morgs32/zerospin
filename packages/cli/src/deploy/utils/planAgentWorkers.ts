import { getAgentNamespaceBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual, mapValues } from 'es-toolkit';

import type { ILoadedAgentRelease } from '../loadReleaseSources.js';

import type { IWorkerVersionBinding } from './readWorkerVersionBindings.js';

export type IDeploymentAgent =
  | { aggregateName: string; agentName: string }
  | { serviceName: string; agentName: string };

export function agentWorkerName(
  instanceId: string,
  systemName: string,
  agent: IDeploymentAgent,
) {
  const fields = [
    instanceId,
    systemName,
    ...('aggregateName' in agent
      ? ['aggregate', agent.aggregateName]
      : ['service', agent.serviceName]),
    agent.agentName,
  ];
  const name = fields.join('--');
  if (
    fields.some(field => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(field)) ||
    name.length > 63
  ) {
    throw makeZerospinError({
      code: 'zerospin-worker-name-invalid',
      message: `Agent identity produces an invalid Cloudflare Worker name: ${name}.`,
    });
  }
  return name;
}

/** Resolve both ends of the executable pair from one catalog selection. */
export function selectedAgentRelease(
  spec: ISystemSpec | null,
  agent: IDeploymentAgent,
): ILoadedAgentRelease['release'] | undefined {
  if ('aggregateName' in agent) {
    const selected =
      spec?.aggregateAgents[agent.aggregateName]?.[agent.agentName];
    return selected && { ...agent, ...selected };
  }
  const selected = spec?.serviceAgents[agent.serviceName]?.[agent.agentName];
  return selected && { ...agent, ...selected };
}

export function selectedAgents(spec: ISystemSpec): IDeploymentAgent[] {
  const agents: IDeploymentAgent[] = [];
  mapValues(spec.aggregateAgents, (selections, aggregateName) =>
    mapValues(selections, (_, agentName) =>
      agents.push({ aggregateName, agentName }),
    ),
  );
  mapValues(spec.serviceAgents, (selections, serviceName) =>
    mapValues(selections, (_, agentName) =>
      agents.push({ serviceName, agentName }),
    ),
  );
  return agents;
}

/*
 * The serving bindings can outlive both selections and the local promotion
 * record. Recover only canonical Agent Worker names for this System, and
 * check the corresponding namespace name before inspecting the Worker.
 */
export const readBoundAgents = Effect.fn('readBoundAgents')(function* (props: {
  instanceId: string;
  systemName: string;
  bindings: readonly IWorkerVersionBinding[];
}) {
  const { instanceId, systemName, bindings } = props;
  const agents: IDeploymentAgent[] = [];
  for (const binding of bindings) {
    const { type, name, script_name: scriptName, class_name: repo } = binding;
    if (
      type !== 'durable_object_namespace' ||
      (repo !== 'AggregateAgentRepo' && repo !== 'ServiceAgentRepo')
    ) {
      continue;
    }
    const [, , , ownerName, agentName] = scriptName?.split('--') ?? [];
    const namespace =
      repo === 'AggregateAgentRepo'
        ? 'AGGREGATE_AGENT_REPO'
        : 'SERVICE_AGENT_REPO';
    if (
      !ownerName ||
      !agentName ||
      name !== getAgentNamespaceBindingName(namespace, ownerName, agentName)
    ) {
      return yield* makeZerospinError(
        'zerospin-agent-worker-namespace-unverified',
      );
    }
    const agent =
      repo === 'AggregateAgentRepo'
        ? { aggregateName: ownerName, agentName }
        : { serviceName: ownerName, agentName };
    const expected = yield* Effect.try({
      try: () => agentWorkerName(instanceId, systemName, agent),
      catch: () =>
        makeZerospinError('zerospin-agent-worker-namespace-unverified'),
    });
    if (expected !== scriptName) {
      return yield* makeZerospinError(
        'zerospin-agent-worker-namespace-unverified',
      );
    }
    agents.push(agent);
  }
  return agents;
});

export function planAgentWorkers(
  instanceId: string,
  incumbent: ISystemSpec | null,
  candidate: ISystemSpec,
  bound: readonly IDeploymentAgent[] = [],
) {
  // Keep stable addresses available for removal recovery and reinstallation preflight.
  const named = new Map(
    [
      ...bound,
      ...(incumbent ? selectedAgents(incumbent) : []),
      ...selectedAgents(candidate),
    ].map(
      agent =>
        [
          agentWorkerName(instanceId, candidate.systemName, agent),
          agent,
        ] as const,
    ),
  );
  return Array.from(named, ([scriptName, agent]) => {
    const before = selectedAgentRelease(incumbent, agent);
    const after = selectedAgentRelease(candidate, agent);
    return {
      agent,
      scriptName,
      added: before === undefined && after !== undefined,
      changed: after !== undefined && !isEqual(before, after),
    };
  });
}
