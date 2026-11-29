import type { ISystem } from '../system/types.ts';

import { getSelectedAgentReleases } from './getAgentRelease.ts';

/** Every selected Agent participates, including Agents without wakes. */
export function getSelectedServiceAgentReleases(
  system: Pick<ISystem, 'serviceAgents' | 'services'>,
) {
  return Object.values(system.serviceAgents).flatMap(agents =>
    Object.values(getSelectedAgentReleases(agents)).map(agent => {
      const release =
        system.services[agent.serviceName]?.releases[agent.serviceVersion];
      if (release === undefined) {
        throw new Error('Agent owner release is not registered');
      }
      return { release, agent };
    }),
  );
}
