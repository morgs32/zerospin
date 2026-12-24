import type { IAgentWorkerConfig } from '../makeDORepo/makeDORepo.js';

export function getAggregateAgentInstallation(
  key: { aggregateName: string; agentName: string },
  system: IAgentWorkerConfig['system'],
) {
  const agent = system.aggregates[key.aggregateName]?.agents?.[key.agentName];
  return agent === undefined
    ? null
    : {
        aggregateVersion: agent.aggregateVersion,
        agentVersion: agent.agentVersion,
      };
}

export function getServiceAgentInstallation(
  key: { serviceName: string; agentName: string },
  system: IAgentWorkerConfig['system'],
) {
  const agent = system.services[key.serviceName]?.agents?.[key.agentName];
  return agent === undefined
    ? null
    : {
        serviceVersion: agent.serviceVersion,
        agentVersion: agent.agentVersion,
      };
}
