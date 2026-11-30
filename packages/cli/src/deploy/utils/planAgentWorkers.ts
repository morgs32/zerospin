import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { isEqual, mapValues } from 'es-toolkit';

import type { ILoadedAgentRelease } from '../loadReleaseSources.js';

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

export function planAgentWorkers(
  instanceId: string,
  incumbent: ISystemSpec | null,
  candidate: ISystemSpec,
) {
  // Keep the old Node namespace reachable for the deployment that stops the installation.
  const named = new Map(
    [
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
      added: before === undefined,
      changed: after !== undefined && !isEqual(before, after),
    };
  });
}
