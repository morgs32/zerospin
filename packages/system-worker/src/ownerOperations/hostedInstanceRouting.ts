import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import type { IOwnerReleaseWorkerBinding } from './ownerReleaseWorkerBindings.js';

type AgentOwner = { aggregateName: string } | { serviceName: string };
type AgentNamespace = Extract<keyof Cloudflare.IDORepoNamespaces, `${string}_AGENT_${string}`>;

declare global {
  namespace Cloudflare {
    interface Env {
      ZEROSPIN_HOSTED_INSTANCE_ROUTING?: {
        openOwner(release: IOwnerRelease): Promise<IOwnerReleaseWorkerBinding & Fetcher>;
        openAgent(agent: AgentOwner & { agentName: string }): Promise<{
          openHostedAgentRepo<N extends AgentNamespace>(namespace: N, name: string):
            Promise<ReturnType<Cloudflare.IDORepoNamespaces[N]['getByName']>>;
        }>;
      };
    }
  }
}

/** Only the platform Instance has a binding that can select any owner in its System. */
export function openHostedOwner(release: IOwnerRelease) {
  const owner = 'aggregateName' in release
    ? { aggregateName: release.aggregateName, aggregateVersion: release.aggregateVersion }
    : { serviceName: release.serviceName, serviceVersion: release.serviceVersion };
  return env.ZEROSPIN_HOSTED_INSTANCE_ROUTING?.openOwner(owner);
}
