import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { IAnyError, IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAgentInitializationRequest } from '../agentRepo/agentRuntimeTypes.js';
import {
  AggregateAgentProjectionKeySchema,
  ServiceAgentProjectionKeySchema,
} from '../agentSubscriptions/agentSubscriptions.js';
import { aggregateAgentRepoMigratableDORepoConfig } from '../AggregateAgentRepo/aggregateAgentRepoMigratableDORepoConfig.js';
import { getAggregateAgentRepo } from '../AggregateAgentRepo/getAggregateAgentRepo.js';
import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IFanoutDelivery } from '../makeFanoutQueue/makeFanoutQueue.js';
import type {
  IResourceBranchCheckpoint,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import { getServiceAgentRepo } from '../ServiceAgentRepo/getServiceAgentRepo.js';
import { serviceAgentRepoMigratableDORepoConfig } from '../ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';
import {
  getHostedReleaseIdentity,
  getInstanceSystemId,
} from '../workerConfiguration/getInstanceSystemId.js';

import type {
  IAgentRepoAddress,
  IHostedAgentOperations,
} from './hostedAgentOperations.js';

type IAgent = { agentName: string; agentVersion: number };
type IHostedAgentRelease = IOwnerRelease & IAgent;
type IAggregateKey = typeof AggregateAgentProjectionKeySchema.Type;
type IServiceKey = typeof ServiceAgentProjectionKeySchema.Type;
type IProjection = IAggregateKey | IServiceKey;

export interface IHostedAgentOwnerRpc {
  retireAgentSubscription(
    key: IProjection,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  readAgentPage(
    key: IProjection,
    cursor: IResourceBranchCursor | null,
  ): Promise<IRpcEnvelope<IResourceBranchPage, IZerospinErrorJson>>;
  enrollAgent(
    key: IProjection,
    checkpoint: IResourceBranchCheckpoint,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
}

const hostedAgentNamespaces = {
  AGGREGATE_AGENT_REPO: aggregateAgentRepoMigratableDORepoConfig.nameUtils,
  SERVICE_AGENT_REPO: serviceAgentRepoMigratableDORepoConfig.nameUtils,
};

export class AgentEnrollmentWorker extends WorkerEntrypoint<Cloudflare.Env> {
  protected get hostedRelease(): IHostedAgentRelease {
    throw new Error('Hosted Agent requires its compiled release');
  }

  getHostedReleaseIdentity() {
    return getHostedReleaseIdentity(this.hostedRelease);
  }

  #requireAddress(
    key: Readonly<Record<string, unknown>>,
    stableAddress = false,
  ) {
    const release = this.hostedRelease;
    const ownerMatches =
      'serviceName' in release
        ? key.serviceName === release.serviceName &&
          (stableAddress || key.serviceVersion === release.serviceVersion)
        : key.aggregateName === release.aggregateName &&
          (stableAddress || key.aggregateVersion === release.aggregateVersion);
    if (
      key.systemId !== getInstanceSystemId() ||
      !ownerMatches ||
      key.agentName !== release.agentName ||
      (!stableAddress && key.agentVersion !== release.agentVersion)
    ) {
      throw new Error('Hosted Agent address mismatch');
    }
  }

  #getRepo(key: IAgentRepoAddress) {
    this.#requireAddress(key, true);
    return 'serviceName' in key
      ? Effect.runPromise(getServiceAgentRepo({ key }))
      : Effect.runPromise(getAggregateAgentRepo({ key }));
  }

  async preflightAgentStorage(key: IAgentRepoAddress) {
    const repo = await this.#getRepo(key);
    using reply = await repo.preflightStorage();
    return { result: reply.result, telemetry: reply.telemetry };
  }

  async initializeAgentRepo(
    key: IAgentRepoAddress,
    request: IAgentInitializationRequest,
  ) {
    const repo = await this.#getRepo(key);
    using reply = await repo.initialize(request);
    return { result: reply.result, telemetry: reply.telemetry };
  }

  async getAgentRepoTableRows(
    namespace: keyof typeof hostedAgentNamespaces,
    name: string,
    input: { tableName: string },
  ) {
    if (!Object.hasOwn(hostedAgentNamespaces, namespace)) {
      throw new Error('Unknown Agent Repo namespace');
    }
    const address: Effect.Effect<
      Readonly<Record<string, unknown>>,
      IAnyError
    > = hostedAgentNamespaces[namespace].parseName(name);
    const key = await Effect.runPromise(address);
    this.#requireAddress(key, true);
    using reply: Awaited<
      ReturnType<IHostedAgentOperations['getAgentRepoTableRows']>
    > &
      Disposable = await this.env[namespace]
      .getByName(name)
      .getRepoTableRows(input);
    return { result: reply.result, telemetry: reply.telemetry };
  }

  async deliverAggregateAgentProjection(
    source: Omit<IAggregateKey, keyof IAgent>,
    agent: IAgent,
    page: IFanoutDelivery<IEvaluatedAggregateCommand>,
  ) {
    const key = Schema.decodeUnknownSync(AggregateAgentProjectionKeySchema)(
      { ...source, ...agent },
      { onExcessProperty: 'error' },
    );
    this.#requireAddress(key);
    const repo = await Effect.runPromise(
      getAggregateAgentRepo({
        key: {
          systemId: key.systemId,
          aggregateName: key.aggregateName,
          aggregateId: key.aggregateId,
          agentName: key.agentName,
        },
      }),
    );
    using reply = await repo.receiveAgentProjection(
      source,
      key.agentVersion,
      page,
    );
    return { result: reply.result, telemetry: reply.telemetry };
  }

  async deliverServiceAgentProjection(
    source: Omit<IServiceKey, keyof IAgent>,
    agent: IAgent,
    page: IFanoutDelivery<IEvaluatedServiceCommand>,
  ) {
    const key = Schema.decodeUnknownSync(ServiceAgentProjectionKeySchema)(
      { ...source, ...agent },
      { onExcessProperty: 'error' },
    );
    this.#requireAddress(key);
    const repo = await Effect.runPromise(
      getServiceAgentRepo({
        key: {
          systemId: key.systemId,
          serviceName: key.serviceName,
          agentName: key.agentName,
        },
      }),
    );
    using reply = await repo.receiveAgentProjection(
      source,
      key.agentVersion,
      page,
    );
    return { result: reply.result, telemetry: reply.telemetry };
  }

  override fetch(): Response {
    return new Response(null, { status: 404 });
  }
}
