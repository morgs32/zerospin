import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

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
interface IHostedOwner
  extends Disposable, IOwnerReleaseWorkerBinding, IOwnerReleaseFetcher {
  getServiceVersionRepo(
    key: Parameters<IOwnerReleaseWorkerBinding['getServiceVersionRepo']>[0],
  ): Promise<
    Awaited<ReturnType<IOwnerReleaseWorkerBinding['getServiceVersionRepo']>> &
      DurableObjectStub<
        Rpc.DurableObjectBranded & IServiceOriginalCommandReceiver
      >
  >;
}

type IAgentOwner = { aggregateName: string } | { serviceName: string };
type IAgentNamespace = Extract<
  keyof Cloudflare.IDORepoNamespaces,
  `${string}_AGENT_${string}`
>;

declare global {
  namespace Cloudflare {
    interface Env {
      ZEROSPIN_HOSTED_INSTANCE_ROUTING?: {
        proveHostedBinding(challenge: string): Promise<string>;
        recoverHostedDeployment(attempt: {
          attemptId: string;
          acceptanceOrder: number;
          hash: string;
        }): Promise<void>;
        openOwner(release: IOwnerRelease): Promise<IHostedOwner>;
        openAgent(agent: IAgentOwner & { agentName: string }): Promise<
          Disposable & {
            openHostedAgentRepo<N extends IAgentNamespace>(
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

function ownerKey(release: IOwnerRelease): IOwnerRelease {
  return 'aggregateName' in release
    ? {
        aggregateName: release.aggregateName,
        aggregateVersion: release.aggregateVersion,
      }
    : {
        serviceName: release.serviceName,
        serviceVersion: release.serviceVersion,
      };
}

/** Only the platform Instance has a binding that can select any owner in its System. */
export function openHostedOwner(release: IOwnerRelease) {
  return env.ZEROSPIN_HOSTED_INSTANCE_ROUTING?.openOwner(ownerKey(release));
}

/** Release a routed owner on completion, failure or fiber interruption. */
export function acquireHostedOwner(release: IOwnerRelease) {
  const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
  if (!routing) return Effect.succeed(undefined);
  return Effect.acquireRelease(
    Effect.promise(() => routing.openOwner(ownerKey(release))),
    owner => Effect.sync(() => owner[Symbol.dispose]()),
  );
}

/** The caller owns any child handle returned by the completed owner call. */
export function withHostedOwner<T>(
  release: IOwnerRelease,
  use: (owner: IHostedOwner) => Promise<T>,
) {
  return openHostedOwner(release)?.then(async owner => {
    using stub = owner;
    return await use(stub);
  });
}

/** Release the routed owner before running a colocated operation in the caller's scope. */
export function finishOwnerCall<A, E, R, E2, R2>(
  call: Effect.Effect<Effect.Effect<A, E, R>, E2, R2>,
) {
  return call.pipe(Effect.scoped, Effect.flatten);
}
