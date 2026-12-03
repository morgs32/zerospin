import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { eq } from 'drizzle-orm';
import { mapValues } from 'es-toolkit';

import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

export type IAgentInstallation = (
  | { aggregateName: string; aggregateId: string; aggregateVersion: number }
  | { serviceName: string; serviceVersion: number }
) & { agentName: string; agentVersion: number };

export const installationPrefix = 'pending-agent-installation/';

/** Freeze the affected instances in the catalog transaction and retain unfinished selections. */
export function recordAgentInstallations(
  tx: ITx<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  previous: ISystemSpec | undefined,
  next: ISystemSpec,
) {
  for (const [key, installation] of kv.list<IAgentInstallation>({
    prefix: installationPrefix,
  })) {
    const selected =
      'serviceName' in installation
        ? next.serviceAgents[installation.serviceName]?.[installation.agentName]
        : next.aggregateAgents[installation.aggregateName]?.[
            installation.agentName
          ];
    if (selected?.agentVersion !== installation.agentVersion) kv.delete(key);
  }
  const record = (installation: IAgentInstallation) =>
    kv.put(installationPrefix + JSON.stringify(installation), installation);
  mapValues(next.serviceAgents, (agents, serviceName) => {
    mapValues(agents, (binding, agentName) => {
      if (
        previous?.serviceAgents[serviceName]?.[agentName]?.agentVersion !==
        binding.agentVersion
      ) {
        record({ serviceName, agentName, ...binding });
      }
    });
  });
  const { aggregates } = systemRepoDbConfig.schema;
  mapValues(next.aggregateAgents, (agents, aggregateName) => {
    let instances: { aggregateId: string }[] | undefined;
    mapValues(agents, (binding, agentName) => {
      if (
        previous?.aggregateAgents[aggregateName]?.[agentName]?.agentVersion ===
        binding.agentVersion
      ) {
        return;
      }
      instances ??= tx
        .select({ aggregateId: aggregates.aggregateId })
        .from(aggregates)
        .where(eq(aggregates.aggregateName, aggregateName))
        .all();
      for (const { aggregateId } of instances) {
        record({ aggregateName, aggregateId, agentName, ...binding });
      }
    });
  });
}
