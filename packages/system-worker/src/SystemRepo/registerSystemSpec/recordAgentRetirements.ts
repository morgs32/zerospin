import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { eq } from 'drizzle-orm';
import { mapValues } from 'es-toolkit';

import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

/** Record the exact retired subscriptions for the instances covered by this catalog change. */
export function recordAgentRetirements(
  tx: ITx<typeof systemRepoDbConfig>,
  previous: ISystemSpec,
  next: ISystemSpec,
) {
  const {
    aggregates,
    pendingAggregateAgentRetirements,
    pendingServiceAgentRetirements,
  } = systemRepoDbConfig.schema;
  mapValues(previous.aggregateAgents, (agents, aggregateName) => {
    mapValues(agents, ({ aggregateVersion, agentVersion }, agentName) => {
      if (
        next.aggregateAgents[aggregateName]?.[agentName]?.agentVersion ===
        agentVersion
      ) {
        return;
      }
      for (const { aggregateId } of tx
        .select({ aggregateId: aggregates.aggregateId })
        .from(aggregates)
        .where(eq(aggregates.aggregateName, aggregateName))
        .all()) {
        tx.insert(pendingAggregateAgentRetirements)
          .values({
            aggregateName,
            aggregateId,
            aggregateVersion,
            agentName,
            agentVersion,
            admissionRetired: false,
          })
          .run();
      }
    });
  });
  mapValues(previous.serviceAgents, (agents, serviceName) => {
    mapValues(agents, ({ serviceVersion, agentVersion }, agentName) => {
      if (
        next.serviceAgents[serviceName]?.[agentName]?.agentVersion ===
        agentVersion
      ) {
        return;
      }
      tx.insert(pendingServiceAgentRetirements)
        .values({
          serviceName,
          serviceVersion,
          agentName,
          agentVersion,
          admissionRetired: false,
        })
        .run();
    });
  });
}
