import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { isEqual, mapValues } from 'es-toolkit';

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

function agentsInSpec(spec: ISystemSpec | null, instanceId: string) {
  const agents = new Map<
    string,
    { agent: IDeploymentAgent; selected: unknown; declarations: unknown }
  >();
  if (!spec) return agents;
  mapValues(spec.aggregates, (owner, aggregateName) =>
    mapValues(owner.agentVersions, (declarations, agentName) => {
      const agent = { aggregateName, agentName };
      agents.set(agentWorkerName(instanceId, spec.systemName, agent), {
        agent,
        selected: spec.aggregateAgents[aggregateName]?.[agentName],
        declarations,
      });
    }),
  );
  mapValues(spec.services, (owner, serviceName) =>
    mapValues(owner.agentVersions, (declarations, agentName) => {
      const agent = { serviceName, agentName };
      agents.set(agentWorkerName(instanceId, spec.systemName, agent), {
        agent,
        selected: spec.serviceAgents[serviceName]?.[agentName],
        declarations,
      });
    }),
  );
  return agents;
}

/** An omitted Agent still needs its own installation to stop registered Nodes. */
export function planAgentWorkers(
  instanceId: string,
  incumbent: ISystemSpec | null,
  candidate: ISystemSpec,
) {
  const before = agentsInSpec(incumbent, instanceId);
  const after = agentsInSpec(candidate, instanceId);
  return [...new Map([...before, ...after])].map(([scriptName, { agent }]) => ({
    agent,
    scriptName,
    added: !before.has(scriptName),
    changed: !isEqual(before.get(scriptName), after.get(scriptName)),
  }));
}
