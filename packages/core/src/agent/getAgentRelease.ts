import { makeZerospinError } from '@zerospin/error';
import { mapValues } from 'es-toolkit';

import type { IAgentRegistry, ISystem } from '../system/types.ts';

export function getSelectedAgentRelease<RELEASE>(
  registry: IAgentRegistry<RELEASE> | undefined,
) {
  return registry?.active === undefined
    ? undefined
    : registry.releases[registry.active];
}

export function getSelectedAgentReleases<RELEASE>(
  registries: Readonly<Record<string, IAgentRegistry<RELEASE>>>,
) {
  const selected: Record<string, RELEASE> = Object.create(null);
  mapValues(registries, (registry, agentName) => {
    if (registry.active === undefined) return;
    const agent = registry.releases[registry.active];
    if (agent === undefined) {
      throw new Error('Selected Agent release is not registered');
    }
    selected[agentName] = agent;
  });
  return selected;
}

export function getAggregateAgentRelease(
  system: Pick<ISystem, 'aggregateAgents'>,
  key: {
    aggregateName: string;
    aggregateVersion: number;
    agentName: string;
    agentVersion: number;
  },
) {
  const agent =
    system.aggregateAgents[key.aggregateName]?.[key.agentName]?.releases[
      key.agentVersion
    ];
  if (
    agent === undefined ||
    agent.aggregateName !== key.aggregateName ||
    agent.aggregateVersion !== key.aggregateVersion
  ) {
    throw makeZerospinError('agent-version-owner-unavailable');
  }
  return agent;
}
export function getServiceAgentRelease(
  system: Pick<ISystem, 'serviceAgents'>,
  key: {
    serviceName: string;
    serviceVersion: number;
    agentName: string;
    agentVersion: number;
  },
) {
  const agent =
    system.serviceAgents[key.serviceName]?.[key.agentName]?.releases[
      key.agentVersion
    ];
  if (
    agent === undefined ||
    agent.serviceName !== key.serviceName ||
    agent.serviceVersion !== key.serviceVersion
  ) {
    throw makeZerospinError('agent-version-owner-unavailable');
  }
  return agent;
}
