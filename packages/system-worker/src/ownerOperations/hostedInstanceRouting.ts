import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import type { IServiceOriginalCommandReceiver } from '../ServiceVersionRepo/types.js';

import type { IOwnerReleaseWorkerBinding } from './ownerReleaseWorkerBindings.js';

/** RPC can transfer a Request; the caller retains its AbortSignal for the operation deadline. */
interface IOwnerReleaseFetcher {
  fetch(request: Request): Promise<Response>;
}

/** Native service bindings are objects, and forwarded Worker RPC handles are callable stubs. */
export function isOwnerReleaseFetcher(
  value: unknown,
): value is IOwnerReleaseFetcher {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    'fetch' in value &&
    typeof value.fetch === 'function'
  );
}

// The trusted Instance also delivers original commands to the owner's ServiceVersionRepo.
interface HostedOwner extends IOwnerReleaseWorkerBinding, IOwnerReleaseFetcher {
  getServiceVersionRepo(
    key: Parameters<IOwnerReleaseWorkerBinding['getServiceVersionRepo']>[0],
  ): Promise<
    Awaited<ReturnType<IOwnerReleaseWorkerBinding['getServiceVersionRepo']>> &
      DurableObjectStub<
        Rpc.DurableObjectBranded & IServiceOriginalCommandReceiver
      >
  >;
}

type AgentOwner = { aggregateName: string } | { serviceName: string };
type AgentNamespace = Extract<
  keyof Cloudflare.IDORepoNamespaces,
  `${string}_AGENT_${string}`
>;

declare global {
  namespace Cloudflare {
    interface Env {
      ZEROSPIN_HOSTED_INSTANCE_ROUTING?: {
        proveHostedBinding(challenge: string): Promise<string>;
        openOwner(release: IOwnerRelease): Promise<HostedOwner>;
        openAgent(agent: AgentOwner & { agentName: string }): Promise<
          Disposable & {
            openHostedAgentRepo<N extends AgentNamespace>(
              namespace: N,
              name: string,
            ): Promise<
              ReturnType<Cloudflare.IDORepoNamespaces[N]['getByName']>
            >;
          }
        >;
      };
    }
  }
}

/** Only the platform Instance has a binding that can select any owner in its System. */
export function openHostedOwner(release: IOwnerRelease) {
  const owner =
    'aggregateName' in release
      ? {
          aggregateName: release.aggregateName,
          aggregateVersion: release.aggregateVersion,
        }
      : {
          serviceName: release.serviceName,
          serviceVersion: release.serviceVersion,
        };
  return env.ZEROSPIN_HOSTED_INSTANCE_ROUTING?.openOwner(owner);
}
