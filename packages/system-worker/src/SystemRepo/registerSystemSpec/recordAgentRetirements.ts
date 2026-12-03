import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { eq } from 'drizzle-orm';
import { mapValues } from 'es-toolkit';

import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

export function removalKey(
  row:
    | {
        aggregateName: string;
        aggregateId: string;
        agentName: string;
        agentVersion: number;
      }
    | { serviceName: string; agentName: string; agentVersion: number },
) {
  const owner =
    'aggregateName' in row
      ? ['aggregate', row.aggregateName, row.aggregateId]
      : ['service', row.serviceName];
  return (
    'removed-agent/' +
    JSON.stringify([...owner, row.agentName, row.agentVersion])
  );
}

/** Record the exact retired subscriptions for the instances covered by this catalog change. */
export function recordAgentRetirements(
  tx: ITx<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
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
        if (!next.aggregateAgents[aggregateName]?.[agentName]) {
          kv.put(
            removalKey({ aggregateName, aggregateId, agentName, agentVersion }),
            true,
          );
        }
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
      if (!next.serviceAgents[serviceName]?.[agentName]) {
        kv.put(removalKey({ serviceName, agentName, agentVersion }), true);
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
