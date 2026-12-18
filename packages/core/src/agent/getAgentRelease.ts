import { makeZerospinError } from '@zerospin/error';

import type { ISystem } from '../system/types.ts';

export function getAggregateAgentRelease(
  system: Pick<ISystem, 'aggregates'>,
  key: {
    aggregateName: string;
    aggregateVersion: number;
    agentName: string;
    agentVersion: number;
  },
) {
  const agent = system.aggregates[key.aggregateName]?.agents?.[key.agentName];
  if (
    agent === undefined ||
    agent.agentVersion !== key.agentVersion ||
    agent.aggregateName !== key.aggregateName ||
    agent.aggregateVersion !== key.aggregateVersion
  ) {
    throw makeZerospinError('agent-version-owner-unavailable');
  }
  return agent;
}

export function getServiceAgentRelease(
  system: Pick<ISystem, 'services'>,
  key: {
    serviceName: string;
    serviceVersion: number;
    agentName: string;
    agentVersion: number;
  },
) {
  const agent = system.services[key.serviceName]?.agents?.[key.agentName];
  if (
    agent === undefined ||
    agent.agentVersion !== key.agentVersion ||
    agent.serviceName !== key.serviceName ||
    agent.serviceVersion !== key.serviceVersion
  ) {
    throw makeZerospinError('agent-version-owner-unavailable');
  }
  return agent;
}
