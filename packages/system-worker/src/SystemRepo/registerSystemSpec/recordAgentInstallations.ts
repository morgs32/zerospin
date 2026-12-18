import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { eq } from 'drizzle-orm';
import { mapValues } from 'es-toolkit';

import type { IHostedDeploymentAttempt } from '../../hostedDeploymentAttempt.js';
import {
  PENDING_OWNER_INITIALIZATION,
  systemRepoDbConfig,
  type IOwnerInitialization,
} from '../systemRepoDbConfig.js';

export type IAgentInstallation = (
  | { aggregateName: string; aggregateId: string; aggregateVersion: number }
  | { serviceName: string; serviceVersion: number }
) & { agentName: string; agentVersion: number };
export type IPendingAgentInstallation = IAgentInstallation & {
  retryFailed?: true;
};

export const installationPrefix = 'pending-agent-installation/';
const failedAggregatePrefix = 'failed-aggregate-agent-installation/';

// The catalog and the AggregateChain RPC construct the same fields in different orders.
function installationKey(installation: IAgentInstallation) {
  return JSON.stringify(installation, Object.keys(installation).sort());
}

function isSelected(system: ISystemSpec, installation: IAgentInstallation) {
  if ('serviceName' in installation) {
    const selected =
      system.serviceAgents[installation.serviceName]?.[installation.agentName];
    return (
      selected?.agentVersion === installation.agentVersion &&
      selected.serviceVersion === installation.serviceVersion
    );
  }
  const selected =
    system.aggregateAgents[installation.aggregateName]?.[
      installation.agentName
    ];
  return (
    selected?.agentVersion === installation.agentVersion &&
    selected.aggregateVersion === installation.aggregateVersion
  );
}

/** A later registration must not expand a promotion already in progress. */
export function recordFailedAggregateAgentInstallation(
  kv: DurableObjectStorage['kv'],
  system: ISystemSpec,
  installation: Extract<IAgentInstallation, { aggregateId: string }>,
) {
  if (!isSelected(system, installation)) return;
  const key = installationKey(installation);
  if (!kv.get(installationPrefix + key)) {
    kv.put(failedAggregatePrefix + key, installation);
  }
}

/** Only a new deployment or an explicit retry takes responsibility for these installations. */
export function retryFailedAggregateInstallations(
  kv: DurableObjectStorage['kv'],
  system: ISystemSpec,
  attempt?: IHostedDeploymentAttempt,
) {
  let queued = false;
  for (const [key, installation] of kv.list<IAgentInstallation>({
    prefix: failedAggregatePrefix,
  })) {
    if (isSelected(system, installation)) {
      // A superseding catalog keeps a selected installation but replaces its own initialization marker.
      kv.put<IPendingAgentInstallation>(
        installationPrefix + installationKey(installation),
        { ...installation, retryFailed: true },
      );
      queued = true;
    }
    kv.delete(key);
  }
  if (!queued) return;
  // Reusing an already initialized catalog also needs an alarm after eviction.
  const pending = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
  const hosted = pending?.hosted ?? (attempt && { ...attempt, services: [] });
  kv.put<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION, {
    hash: system.hash,
    ...(hosted && { hosted }),
  });
}

/** Freeze the affected instances in the catalog transaction and retain unfinished selections. */
export function recordAgentInstallations(
  tx: ITx<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  previous: ISystemSpec | undefined,
  next: ISystemSpec,
) {
  for (const [key, installation] of kv.list<IPendingAgentInstallation>({
    prefix: installationPrefix,
  })) {
    if (!isSelected(next, installation)) kv.delete(key);
  }
  const record = (installation: IAgentInstallation) =>
    kv.put(installationPrefix + installationKey(installation), installation);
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
