import type { ISystem } from '@zerospin/core/system/types';

export function getAggregateAgentInstallation(
  key: { aggregateName: string; agentName: string },
  system: ISystem,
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
  system: ISystem,
) {
  const agent = system.services[key.serviceName]?.agents?.[key.agentName];
  return agent === undefined
    ? null
    : {
        serviceVersion: agent.serviceVersion,
        agentVersion: agent.agentVersion,
      };
}
