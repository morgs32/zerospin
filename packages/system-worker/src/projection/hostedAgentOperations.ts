import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import type { IServiceAgentNodeRpc } from '../agentNodeRepo/agentNodeBindings.js';
import type { IExpectedAgentInstallation } from '../agentNodeRepo/agentNodeRuntimeTypes.js';
import { getAggregateAgentNodeRepo } from '../AggregateAgentNodeRepo/getAggregateAgentNodeRepo.js';
import { getServiceAgentNodeRepo } from '../ServiceAgentNodeRepo/getServiceAgentNodeRepo.js';

export type IAgentNodeAddress = Parameters<
  typeof getAggregateAgentNodeRepo | typeof getServiceAgentNodeRepo
>[0]['key'];
export type IAgentNamespace = Extract<
  keyof Cloudflare.IDORepoNamespaces,
  `${string}_AGENT_${string}`
>;

export interface IHostedAgentOperations {
  initializeAgentNode(
    key: IAgentNodeAddress,
    retryFailed: boolean,
    binding: IExpectedAgentInstallation,
  ): ReturnType<IServiceAgentNodeRpc['initialize']>;
  getAgentRepoTableRows(
    address: IAgentNodeAddress,
    namespace: IAgentNamespace,
    name: string,
    input: { tableName: string },
  ): ReturnType<IServiceAgentNodeRpc['getRepoTableRows']>;
}

/** The Agent Worker owns the Node namespace on Cloud. Fixed placements have it directly. */
export const initializeAgentNode = Effect.fn('initializeAgentNode')(function* (
  key: IAgentNodeAddress,
  retryFailed: boolean,
  binding: IExpectedAgentInstallation,
) {
  const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
  if (routing) {
    return yield* Effect.promise(() =>
      routing.initializeAgentNode(key, retryFailed, binding),
    );
  }
  const node = yield* 'serviceName' in key
    ? getServiceAgentNodeRepo({ key })
    : getAggregateAgentNodeRepo({ key });
  return yield* Effect.promise(() => node.initialize(retryFailed, binding));
});
