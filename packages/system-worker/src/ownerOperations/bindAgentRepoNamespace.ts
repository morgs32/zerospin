import type { IZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';
import type { IRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';

import './hostedInstanceRouting.js';

type AgentAddress = ({ aggregateName: string } | { serviceName: string }) & {
  agentName: string;
};

export function bindAgentRepoNamespace<
  KEY extends AgentAddress,
  N extends Extract<
    keyof Cloudflare.IDORepoNamespaces,
    `${string}_AGENT_${string}`
  >,
>(
  names: IRepoNameUtils<KEY>,
  namespace: N,
  resolvePlacement: (
    key: KEY,
  ) =>
    | {
        getByName(
          name: string,
        ): ReturnType<Cloudflare.IDORepoNamespaces[N]['getByName']>;
      }
    | undefined,
): (props: {
  key: KEY;
}) => Effect.Effect<
  ReturnType<Cloudflare.IDORepoNamespaces[N]['getByName']>,
  IZerospinError<'repo-key-encode-failed'>
> {
  const openLocal = bindRepoNamespace(names, namespace, resolvePlacement);
  return Effect.fn('AgentRepo.getRepo')(function* ({ key }: { key: KEY }) {
    const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
    if (routing) {
      const name = yield* names.makeName(key);
      return yield* Effect.promise(async () => {
        using worker = await routing.openAgent(key);
        return await worker.openHostedAgentRepo(namespace, name);
      });
    }
    return yield* openLocal({ key });
  });
}
