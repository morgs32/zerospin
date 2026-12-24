import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import type { IServiceAgentRepoRpc } from '../agentRepo/agentRepoBindings.js';
import type { IAgentInitializationRequest } from '../agentRepo/agentRuntimeTypes.js';
import { getAggregateAgentRepo } from '../AggregateAgentRepo/getAggregateAgentRepo.js';
import { getServiceAgentRepo } from '../ServiceAgentRepo/getServiceAgentRepo.js';

export type IAgentRepoAddress = Parameters<
  typeof getAggregateAgentRepo | typeof getServiceAgentRepo
>[0]['key'];
export type IAgentNamespace = Extract<
  keyof Cloudflare.IDORepoNamespaces,
  `${string}_AGENT_${string}`
>;

export interface IHostedAgentOperations {
  preflightAgentStorage(
    key: IAgentRepoAddress,
  ): ReturnType<IServiceAgentRepoRpc['preflightStorage']>;
  initializeAgentRepo(
    key: IAgentRepoAddress,
    request: IAgentInitializationRequest,
  ): ReturnType<IServiceAgentRepoRpc['initialize']>;
  getAgentRepoTableRows(
    address: IAgentRepoAddress,
    namespace: IAgentNamespace,
    name: string,
    input: { tableName: string },
  ): ReturnType<IServiceAgentRepoRpc['getRepoTableRows']>;
}

/** The Agent Worker owns the Repo namespace on Cloud. Fixed placements have it directly. */
export const initializeAgentRepo = Effect.fn('initializeAgentRepo')(function* (
  key: IAgentRepoAddress,
  request: IAgentInitializationRequest,
) {
  const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
  if (routing) {
    return yield* Effect.promise(() =>
      routing.initializeAgentRepo(key, request),
    );
  }
  const repo = yield* 'serviceName' in key
    ? getServiceAgentRepo({ key })
    : getAggregateAgentRepo({ key });
  return yield* Effect.promise(() => repo.initialize(request));
});
