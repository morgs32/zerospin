import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IAnyError, IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IExpectedAgentInstallation } from '../agentNodeRepo/agentNodeRuntimeTypes.js';
import { aggregateAgentNodeRepoMigratableDORepoConfig } from '../AggregateAgentNodeRepo/aggregateAgentNodeRepoMigratableDORepoConfig.js';
import { getAggregateAgentNodeRepo } from '../AggregateAgentNodeRepo/getAggregateAgentNodeRepo.js';
import { aggregateAgentVersionChainNameUtils } from '../AggregateAgentVersionChain/aggregateAgentVersionChainName.js';
import {
  AggregateAgentProjectionKeySchema,
  aggregateAgentVersionRepoNameUtils,
} from '../AggregateAgentVersionRepo/aggregateAgentVersionRepoName.js';
import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { IFanoutDelivery } from '../makeFanoutQueue/makeFanoutQueue.js';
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
import { getServiceAgentNodeRepo } from '../ServiceAgentNodeRepo/getServiceAgentNodeRepo.js';
import { serviceAgentNodeRepoMigratableDORepoConfig } from '../ServiceAgentNodeRepo/serviceAgentNodeRepoMigratableDORepoConfig.js';
import { serviceAgentVersionChainNameUtils } from '../ServiceAgentVersionChain/serviceAgentVersionChainName.js';
import {
  ServiceAgentProjectionKeySchema,
  serviceAgentVersionRepoNameUtils,
} from '../ServiceAgentVersionRepo/serviceAgentVersionRepoName.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import {
  getHostedReleaseIdentity,
  getInstanceSystemId,
} from '../workerConfiguration/getInstanceSystemId.js';

import type {
  IAgentNodeAddress,
  IHostedAgentOperations,
} from './hostedAgentOperations.js';

type IAgent = { agentName: string; agentVersion: number };
type IHostedAgentRelease = IOwnerRelease & IAgent;
type IAggregateKey = typeof AggregateAgentProjectionKeySchema.Type;
type IServiceKey = typeof ServiceAgentProjectionKeySchema.Type;
type IProjection = IAggregateKey | IServiceKey;

export interface IHostedAgentOwnerRpc {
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
const advanceEnrollment = Effect.fn('AgentWorker.advanceEnrollment')(function* (
  key: IProjection,
  issuer: IHostedAgentOwnerRpc | undefined,
) {
  const aggregate = 'aggregateName' in key;
  // 1 — A completed import can still be waiting for either Chain to reply.
  const projection = yield* aggregate
    ? getAggregateAgentVersionRepo({ key })
    : getServiceAgentVersionRepo({ key });
  const progress = yield* Effect.promise(() => projection.readImportProgress());
  if (progress.acknowledged) return true;
  let checkpoint = progress.checkpoint;
  if (checkpoint === null) {
    const page = yield* (
      issuer
        ? Effect.promise(() => issuer.readAgentPage(key, progress.cursor))
        : Effect.gen(function* () {
            const owner = yield* aggregate
              ? getAggregateVersionRepo({ key })
              : getServiceVersionRepo({ key });
            return yield* Effect.promise(() => owner.readPage(progress.cursor));
          })
    ).pipe(Effect.flatMap(readRpcEnvelope));
    checkpoint = yield* Effect.promise(() =>
      projection.importOwnerPage(progress.cursor, page),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (checkpoint === null) return false;
  }

  // 2 — The final page represents the inclusive prefix through this position.
  const history = yield* aggregate
    ? getAggregateAgentVersionChain({ key })
    : getServiceAgentVersionChain({ key });
  yield* Effect.promise(() => history.initializeCheckpoint(checkpoint)).pipe(
    Effect.flatMap(readRpcEnvelope),
  );

  // 3 — Only this acknowledgement lets makeAgentEnrollment finish recovery.
  if (issuer) {
    yield* Effect.promise(() => issuer.enrollAgent(key, checkpoint)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
  } else {
    const source = yield* aggregate
      ? getAggregateVersionChain({ key })
      : getServiceVersionChain({ key });
    yield* Effect.promise(() =>
      source.enrollAgentFromImportedCheckpoint({
        agentName: key.agentName,
        agentVersion: key.agentVersion,
        checkpoint,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  }
  return true;
});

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

  async initializeAgentNode(
    key: IAgentNodeAddress,
    retryFailed: boolean,
    binding: IExpectedAgentInstallation,
  ) {
    this.#requireAddress(key, true);
    const node =
      'serviceName' in key
        ? await Effect.runPromise(getServiceAgentNodeRepo({ key }))
        : await Effect.runPromise(getAggregateAgentNodeRepo({ key }));
    using reply = await node.initialize(retryFailed, binding);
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
    this.#requireAddress(key, namespace.endsWith('_NODE_REPO'));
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
    const repo = await Effect.runPromise(getAggregateAgentVersionRepo({ key }));
    using reply = await repo.receiveAgentProjection(source, page);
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
    const repo = await Effect.runPromise(getServiceAgentVersionRepo({ key }));
    using reply = await repo.receiveAgentProjection(source, page);
    return { result: reply.result, telemetry: reply.telemetry };
  }

  override fetch(): Response {
    return new Response(null, { status: 404 });
  }

  advanceAggregateAgentEnrollment(key: IAggregateKey): IEnrollmentReply {
    return this.#advanceEnrollment(key);
  }

  advanceServiceAgentEnrollment(key: IServiceKey): IEnrollmentReply {
    return this.#advanceEnrollment(key);
  }

  #advanceEnrollment(key: IProjection) {
    const issuer = this.env.ZEROSPIN_AGENT_OWNER;
    if (issuer) this.#requireAddress(key);
    return Effect.runPromise(
      makeWorkerRpcEnvelope(advanceEnrollment(key, issuer)),
    );
  }
}
