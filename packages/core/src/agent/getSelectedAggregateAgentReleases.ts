import type { ISystem } from '../system/types.ts';

import { getSelectedAgentReleases } from './getAgentRelease.ts';

/** Every selected Agent participates, including Agents without wakes. */
export function getSelectedAggregateAgentReleases(
  system: Pick<ISystem, 'aggregateAgents' | 'aggregates'>,
) {
  return Object.values(system.aggregateAgents).flatMap(agents =>
    Object.values(getSelectedAgentReleases(agents)).map(agent => {
      const release =
        system.aggregates[agent.aggregateName]?.releases[
          agent.aggregateVersion
        ];
      if (release === undefined) {
        throw new Error('Agent owner release is not registered');
      }
      return { release, agent };
    }),
  );
}
