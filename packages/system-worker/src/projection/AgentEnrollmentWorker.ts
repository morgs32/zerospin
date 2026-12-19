import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IAnyError, IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { aggregateAgentNodeRepoMigratableDORepoConfig } from '../AggregateAgentNodeRepo/aggregateAgentNodeRepoMigratableDORepoConfig.js';
import { aggregateAgentVersionChainNameUtils } from '../AggregateAgentVersionChain/aggregateAgentVersionChainName.js';
import {
  AggregateAgentProjectionKeySchema,
  aggregateAgentVersionRepoNameUtils,
} from '../AggregateAgentVersionRepo/aggregateAgentVersionRepoName.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  getAggregateAgentVersionChain,
  getAggregateAgentVersionRepo,
  getAggregateVersionChain,
  getServiceAgentVersionChain,
  getServiceAgentVersionRepo,
  getServiceVersionChain,
} from '../ownerOperations/releaseRepoNamespaces.js';
import type {
  IResourceBranchCheckpoint,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import { makeWorkerRpcEnvelope } from '../runWorkerInvocation/runWorkerInvocation.js';
import { serviceAgentNodeRepoMigratableDORepoConfig } from '../ServiceAgentNodeRepo/serviceAgentNodeRepoMigratableDORepoConfig.js';
import { serviceAgentVersionChainNameUtils } from '../ServiceAgentVersionChain/serviceAgentVersionChainName.js';
import {
  ServiceAgentProjectionKeySchema,
  serviceAgentVersionRepoNameUtils,
} from '../ServiceAgentVersionRepo/serviceAgentVersionRepoName.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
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
type IEnrollmentChain = {
  getEvaluatedCommandPage(input: {
    afterIndex: 0;
    maxIndex: 0;
  }): Promise<IRpcEnvelope<{ lastIndex: number }, IZerospinErrorJson>>;
  enrollAgentFromImportedCheckpoint(
    input: IAgent & { checkpoint: IResourceBranchCheckpoint },
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
};
type IAggregateKey = typeof AggregateAgentProjectionKeySchema.Type;
type IServiceKey = typeof ServiceAgentProjectionKeySchema.Type;

export interface IHostedAgentOwnerRpc extends Disposable {
  getAggregateVersionRepo(key: IAggregateKey): Promise<IPageSource>;
  getAggregateVersionChain(key: IAggregateKey): Promise<IEnrollmentChain>;
  getServiceVersionRepo(key: IServiceKey): Promise<IPageSource>;
  getServiceVersionChain(key: IServiceKey): Promise<IEnrollmentChain>;
}

const hostedAgentNamespaces = {
  AGGREGATE_AGENT_NODE_REPO:
    aggregateAgentNodeRepoMigratableDORepoConfig.nameUtils,
  AGGREGATE_AGENT_VERSION_REPO: aggregateAgentVersionRepoNameUtils,
  AGGREGATE_AGENT_VERSION_CHAIN: aggregateAgentVersionChainNameUtils,
  SERVICE_AGENT_NODE_REPO: serviceAgentNodeRepoMigratableDORepoConfig.nameUtils,
  SERVICE_AGENT_VERSION_REPO: serviceAgentVersionRepoNameUtils,
  SERVICE_AGENT_VERSION_CHAIN: serviceAgentVersionChainNameUtils,
};

type IEnrollmentReply = Promise<IRpcEnvelope<boolean, IZerospinErrorJson>>;

/*
 * AgentWorker resumes one projection import without holding either Repo's
 * transaction open across the call to the other Repo.
 *
 * 1. Resume the import at its durable cursor.
 * 2. Initialize selected history at the inclusive checkpoint.
 * 3. Subscribe the projection to later owner commands.
 */
const advanceEnrollment = Effect.fn('AgentWorker.advanceEnrollment')(
  function* (props: {
    agent: { agentName: string; agentVersion: number };
    projection: ReturnType<
      typeof getAggregateAgentVersionRepo | typeof getServiceAgentVersionRepo
    >;
    owner: Effect.Effect<IPageSource, IAnyError>;
    history: ReturnType<
      typeof getAggregateAgentVersionChain | typeof getServiceAgentVersionChain
    >;
    source: Effect.Effect<IEnrollmentChain, IAnyError>;
  }) {

    // 1 — A completed import can still be waiting for either Chain to reply.
    const projection = yield* props.projection;
    const progress = yield* Effect.promise(() =>
      projection.readImportProgress(),
    );
    if (progress.acknowledged) return true;
    let checkpoint = progress.checkpoint;
    if (checkpoint === null) {
      const owner = yield* props.owner;
      const page = yield* Effect.promise(() =>
        owner.readPage(progress.cursor),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      checkpoint = yield* Effect.promise(() =>
        projection.importOwnerPage(progress.cursor, page),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (checkpoint === null) return false;
    }

    // 2 — The final page already represents every command through this position.
    const history = yield* props.history;
    yield* Effect.promise(() => history.initializeCheckpoint(checkpoint)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );

    // 3 — Only this acknowledgement lets makeAgentEnrollment finish recovery.
    const source = yield* props.source;
    yield* Effect.promise(() =>
      source.enrollAgentFromImportedCheckpoint({
        agentName: props.agent.agentName,
        agentVersion: props.agent.agentVersion,
        checkpoint,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    return true;
  },
);

export class AgentEnrollmentWorker extends WorkerEntrypoint<Cloudflare.Env> {
  protected get hostedRelease(): IHostedAgentRelease {
    throw new Error('Hosted Agent requires its compiled release');
  }

  getHostedReleaseIdentity() {
    return getHostedReleaseIdentity(this.hostedRelease);
  }

  #requireAddress(key: Readonly<Record<string, unknown>>, node = false) {
    const release = this.hostedRelease;
    const ownerMatches =
      'serviceName' in release
        ? key.serviceName === release.serviceName &&
          (node || key.serviceVersion === release.serviceVersion)
        : key.aggregateName === release.aggregateName &&
          (node || key.aggregateVersion === release.aggregateVersion);
    if (
      key.systemId !== getInstanceSystemId() ||
      !ownerMatches ||
      key.agentName !== release.agentName ||
      (!node && key.agentVersion !== release.agentVersion)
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
    this.#requireAddress(key, namespace.endsWith('_NODE_REPO'));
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
    const repo = await Effect.runPromise(getAggregateAgentVersionRepo({ key }));
    return await repo.agentVersionChainFanoutSubscriber(source);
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
    const repo = await Effect.runPromise(getServiceAgentVersionRepo({ key }));
    return await repo.agentVersionRepoFanoutSubscriber(source);
  }

  override fetch(): Response {
    return new Response(null, { status: 404 });
  }

  advanceAggregateAgentEnrollment(
    key: typeof AggregateAgentProjectionKeySchema.Type,
  ): IEnrollmentReply {
    const issuer = this.env.ZEROSPIN_AGENT_OWNER;
    if (issuer) this.#requireAddress(key);
    return Effect.runPromise(
      makeWorkerRpcEnvelope(
        advanceEnrollment({
          agent: key,
          projection: getAggregateAgentVersionRepo({ key }),
          owner: issuer
            ? Effect.promise(async () => {
                using owner = await issuer.openOwner();
                return await owner.getAggregateVersionRepo(key);
              })
            : getAggregateVersionRepo({ key }),
          history: getAggregateAgentVersionChain({ key }),
          source: issuer
            ? Effect.promise(async () => {
                using owner = await issuer.openOwner();
                return await owner.getAggregateVersionChain(key);
              })
            : getAggregateVersionChain({ key }),
        }),
      ),
    );
  }

  advanceServiceAgentEnrollment(
    key: typeof ServiceAgentProjectionKeySchema.Type,
  ): IEnrollmentReply {
    const issuer = this.env.ZEROSPIN_AGENT_OWNER;
    if (issuer) this.#requireAddress(key);
    return Effect.runPromise(
      makeWorkerRpcEnvelope(
        advanceEnrollment({
          agent: key,
          projection: getServiceAgentVersionRepo({ key }),
          owner: issuer
            ? Effect.promise(async () => {
                using owner = await issuer.openOwner();
                return await owner.getServiceVersionRepo(key);
              })
            : getServiceVersionRepo({ key }),
          history: getServiceAgentVersionChain({ key }),
          source: issuer
            ? Effect.promise(async () => {
                using owner = await issuer.openOwner();
                return await owner.getServiceVersionChain(key);
              })
            : getServiceVersionChain({ key }),
        }),
      ),
    );
  }
}
