import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import '../ownerOperations/hostedInstanceRouting.js';

import type { IRepoNameUtils } from './makeRepoNameUtils.js';

/** Resolve a Durable Object binding by the same name in either Worker placement. */
export function bindRepoNamespace<
  KEY,
  BINDING extends keyof Cloudflare.IDORepoNamespaces,
>(
  nameUtils: IRepoNameUtils<KEY>,
  namespaceBinding: BINDING,
  resolvePlacement?: (key: KEY) =>
    | {
        getByName(
          name: string,
        ): ReturnType<Cloudflare.IDORepoNamespaces[BINDING]['getByName']>;
      }
    | undefined,
) {
  return Effect.fn('DORepo.getRepo')(function* (props: { key: KEY }) {
    const name = yield* nameUtils.makeName(props.key);
    const namespaces: {
      [K in keyof Cloudflare.IDORepoNamespaces]: {
        getByName(
          name: string,
        ): ReturnType<Cloudflare.IDORepoNamespaces[K]['getByName']>;
      };
    } = env;
    const placement =
      resolvePlacement?.(props.key) ?? namespaces[namespaceBinding];
    if (placement === undefined && env.ZEROSPIN_HOSTED_INSTANCE_ROUTING && resolvePlacement &&
      typeof props.key === 'object' && props.key !== null && 'agentName' in props.key &&
      typeof props.key.agentName === 'string') {
      const key = props.key;
      const owner = 'aggregateName' in key && typeof key.aggregateName === 'string'
        ? { aggregateName: key.aggregateName }
        : 'serviceName' in key && typeof key.serviceName === 'string'
          ? { serviceName: key.serviceName }
          : undefined;
      if (owner && /^(AGGREGATE|SERVICE)_AGENT_(NODE_REPO|VERSION_REPO|VERSION_CHAIN)$/.test(namespaceBinding)) {
        const router = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
        const agent = { ...owner, agentName: props.key.agentName };
        return yield* Effect.promise(async () => {
          const worker = await router.openAgent(agent);
          return await worker.openHostedAgentRepo(namespaceBinding as Extract<BINDING, `${string}_AGENT_${string}`>, name) as ReturnType<Cloudflare.IDORepoNamespaces[BINDING]['getByName']>;
        });
      }
    }
    return placement.getByName(name);
  });
}
