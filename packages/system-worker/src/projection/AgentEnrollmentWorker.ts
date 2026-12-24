import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { IAnyError, IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  AggregateAgentProjectionKeySchema,
  ServiceAgentProjectionKeySchema,
} from '../agentSubscriptions/agentSubscriptions.js';
import { aggregateAgentRepoMigratableDORepoConfig } from '../AggregateAgentRepo/aggregateAgentRepoMigratableDORepoConfig.js';
import { getAggregateAgentRepo } from '../AggregateAgentRepo/getAggregateAgentRepo.js';
import type {
  IResourceBranchCheckpoint,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import { getServiceAgentRepo } from '../ServiceAgentRepo/getServiceAgentRepo.js';
import { serviceAgentRepoMigratableDORepoConfig } from '../ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.js';
import {
  getHostedReleaseIdentity,
  getInstanceSystemId,
} from '../workerConfiguration/getInstanceSystemId.js';

type IAgent = { agentName: string; agentVersion: number };
type IHostedAgentRelease = IOwnerRelease & IAgent;
type IPageSource = {
  readPage(
    cursor: IResourceBranchCursor | null,
  ): Promise<IRpcEnvelope<IResourceBranchPage, IZerospinErrorJson>>;
};
type ISubscriptionChain = {
  retireAgentSubscription(
    input: IAgent,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  enrollAgentFromImportedCheckpoint(
    input: IAgent & { checkpoint: IResourceBranchCheckpoint },
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
};
type IAggregateKey = typeof AggregateAgentProjectionKeySchema.Type;
type IServiceKey = typeof ServiceAgentProjectionKeySchema.Type;

export interface IHostedAgentOwnerRpc extends Disposable {
  getAggregateVersionRepo(key: IAggregateKey): Promise<IPageSource>;
  getAggregateVersionChain(key: IAggregateKey): Promise<ISubscriptionChain>;
  getServiceVersionRepo(key: IServiceKey): Promise<IPageSource>;
  getServiceVersionChain(key: IServiceKey): Promise<ISubscriptionChain>;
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

  async openHostedAgentRepo(
    namespace: keyof typeof hostedAgentNamespaces,
    name: string,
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
    return this.env[namespace].getByName(name);
  }

  async openAggregateAgentProjection(
    source: Omit<IAggregateKey, keyof IAgent>,
    agent: IAgent,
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
    return await repo.agentFanoutSubscriber(source, key.agentVersion);
  }

  async openServiceAgentProjection(
    source: Omit<IServiceKey, keyof IAgent>,
    agent: IAgent,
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
    return await repo.agentFanoutSubscriber(source, key.agentVersion);
  }

  override fetch(): Response {
    return new Response(null, { status: 404 });
  }
}
