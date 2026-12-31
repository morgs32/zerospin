import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { eq } from 'drizzle-orm';
import { mapValues } from 'es-toolkit';

import type { IHostedCatalogCommit } from '../../hostedDeploymentAttempt.js';
import {
  PENDING_OWNER_INITIALIZATION,
  systemRepoDbConfig,
  type IOwnerInitialization,
} from '../systemRepoDbConfig.js';

export type IAgentInstallation = (
  | { aggregateName: string; aggregateId: string; aggregateVersion: number }
  | { serviceName: string; serviceVersion: number }
) & { agentName: string; agentVersion: number };

const AGENT_IMPORT_ATTEMPT = 'agent-import-attempt';

export function readAgentImportAttempt(kv: DurableObjectStorage['kv']) {
  return kv.get<number>(AGENT_IMPORT_ATTEMPT) ?? 0;
}

export const installationPrefix = 'pending-agent-installation/';
const failedAggregatePrefix = 'failed-aggregate-agent-installation/';

// The catalog and the AggregateChain RPC construct the same fields in different orders.
function installationKey(installation: IAgentInstallation) {
  return JSON.stringify(installation, Object.keys(installation).sort());
}

export function hasPendingAgentInstallation(
  kv: DurableObjectStorage['kv'],
  installation: IAgentInstallation,
) {
  return (
    kv.get(installationPrefix + installationKey(installation)) !== undefined
  );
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
  if (!hasPendingAgentInstallation(kv, installation)) {
    kv.put(failedAggregatePrefix + installationKey(installation), installation);
  }
}

/** Only a new deployment or an explicit retry takes responsibility for these installations. */
export function requestAgentImportAttempt(
  kv: DurableObjectStorage['kv'],
  system: ISystemSpec,
  attempt?: IHostedCatalogCommit,
) {
  for (const [key, installation] of kv.list<IAgentInstallation>({
    prefix: failedAggregatePrefix,
  })) {
    if (isSelected(system, installation)) {
      kv.put(installationPrefix + installationKey(installation), installation);
    }
    kv.delete(key);
  }
  if (!Array.from(kv.list({ prefix: installationPrefix, limit: 1 })).length) {
    return;
  }

  // All outstanding installations share the request. Only a deployment or
  // explicit initialization advances it. Alarm recovery repeats the same number.
  kv.put(AGENT_IMPORT_ATTEMPT, readAgentImportAttempt(kv) + 1);
  // Reusing an already initialized catalog also needs an alarm after eviction.
  const pending = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
  const hosted = attempt
    ? { ...attempt, owners: pending?.hosted?.owners ?? null }
    : pending?.hosted;
  kv.put<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION, {
    hash: system.hash,
    ...(hosted
      ? { hosted }
      : { localAttemptId: pending?.localAttemptId ?? crypto.randomUUID() }),
  });
}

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
