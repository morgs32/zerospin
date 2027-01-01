import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import { PREPARE_AGGREGATE_REPLAY_PATH } from '@zerospin/core/system/ownerReleaseDeployment';
import { AggregateActorVersionRepo } from '@zerospin/system-worker/AggregateActorVersionRepo/AggregateActorVersionRepo';
import { authenticateAggregate } from '@zerospin/system-worker/AggregateApi/authenticate/authenticateAggregate/authenticateAggregate';
import {
  AggregateReplaySourceRequestSchema,
  prepareAggregateReplaySource,
} from '@zerospin/system-worker/aggregateReplayAdapter/prepareAggregateReplaySource';
import { AggregateVersionArchive } from '@zerospin/system-worker/AggregateVersionArchive/AggregateVersionArchive';
import { AggregateVersionChain } from '@zerospin/system-worker/AggregateVersionChain/AggregateVersionChain';
import {
  acceptAggregateSessionSocket,
  AGGREGATE_SESSION_SOCKET_PATH,
} from '@zerospin/system-worker/ownerOperations/acceptAggregateSessionSocket';
import type { IAggregateOperations } from '@zerospin/system-worker/ownerOperations/ownerReleaseWorkerBindings';
import {
  validateNativeAggregateActorSession,
  type IAggregateActorSessionAdmission,
} from '@zerospin/system-worker/ownerOperations/validateNativeActorSession';
import {
  AggregateAdmissionInputSchema,
  validateNativeAggregateAdmission,
} from '@zerospin/system-worker/ownerOperations/validateReleaseAdmission';
import { makeWorkerRpcEnvelope } from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import {
  getHostedReleaseIdentity,
  getInstanceSystemId,
} from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { deserialize } from 'capnweb';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AggregateVersionRepo } from './AggregateVersionRepo/AggregateVersionRepo.js';
import {
  configureOwnerReleaseRuntime,
  type IOwnerReleaseWorkerConfig,
} from './ownerReleaseRuntime.js';
import {
  encodeReplayPreparation,
  handleOwnerReleaseRequest,
  readOwnerReleaseDeclaration,
  readOwnerReleaseIdentity,
} from './OwnerReleaseWorker.js';
import { ownerReadResult, ownerReply } from './ownerReply.js';

export type { IOwnerReleaseWorkerConfig } from './ownerReleaseRuntime.js';

const decodeReplayRequest = Schema.decodeUnknownSync(
  AggregateReplaySourceRequestSchema,
);

/** Bind the authored release to its Worker and Durable Object exports. */
export function makeAggregateReleaseWorker(
  release: IAnyAggregateRelease,
  config: IOwnerReleaseWorkerConfig,
): {
  AggregateReleaseWorker: new (
    ...args: ConstructorParameters<typeof WorkerEntrypoint<Cloudflare.Env>>
  ) => WorkerEntrypoint &
    IAggregateOperations & {
      getHostedReleaseIdentity(): ReturnType<typeof getHostedReleaseIdentity>;
      fetch(request: Request): Promise<Response>;
      getOwnerReleaseDeclaration(): ReturnType<
        typeof readOwnerReleaseDeclaration
      >;
      getOwnerReleaseIdentity(): NonNullable<
        ReturnType<typeof readOwnerReleaseIdentity>
      >;
    };
  AggregateVersionRepo: typeof AggregateVersionRepo;
  AggregateVersionChain: typeof AggregateVersionChain;
  AggregateVersionArchive: typeof AggregateVersionArchive;
  AggregateActorVersionRepo: typeof AggregateActorVersionRepo;
} {
  const expectedRelease = {
    aggregateName: release.name,
    aggregateVersion: release.version,
  };
  const runtime = configureOwnerReleaseRuntime(config, release);
  class AggregateReleaseWorker extends WorkerEntrypoint {
    getHostedReleaseIdentity() {
      return getHostedReleaseIdentity(expectedRelease);
    }

    getOwnerReleaseIdentity() {
      const identity = readOwnerReleaseIdentity(config, expectedRelease);
      if (identity === undefined) {
        throw new Error('owner-release-worker-identity-invalid');
      }
      return identity;
    }

    getOwnerReleaseDeclaration() {
      return readOwnerReleaseDeclaration(
        this.getOwnerReleaseIdentity(),
        release,
      );
    }

    override async fetch(request: Request) {
      const identity = readOwnerReleaseIdentity(config, expectedRelease);
      if (new URL(request.url).pathname === AGGREGATE_SESSION_SOCKET_PATH) {
        if (identity === undefined) {
          return Response.json(
            { code: 'owner-release-worker-identity-invalid' },
            { status: 503 },
          );
        }
        return acceptAggregateSessionSocket(
          request,
          identity.systemId,
          expectedRelease,
        );
      }
      return handleOwnerReleaseRequest(
        request,
        identity,
        release,
        runtime,
        async (request, pathname) => {
          if (pathname !== PREPARE_AGGREGATE_REPLAY_PATH) {
            return new Response(null, { status: 404 });
          }
          let input: ReturnType<typeof decodeReplayRequest>;
          try {
            input = decodeReplayRequest(deserialize(await request.text()), {
              onExcessProperty: 'error',
            });
          } catch {
            return Response.json(
              { code: 'aggregate-replay-adapter-request-invalid' },
              { status: 400 },
            );
          }
          return encodeReplayPreparation(
            prepareAggregateReplaySource(release, input),
            'aggregate-replay-adapter-source-failed',
          );
        },
      );
    }

    #requireRelease(key: {
      systemId: string;
      aggregateName: string;
      aggregateVersion: number;
    }) {
      if (
        readOwnerReleaseIdentity(config, expectedRelease) === undefined ||
        key.systemId !== getInstanceSystemId() ||
        key.aggregateName !== release.name ||
        key.aggregateVersion !== release.version
      ) {
        throw new Error(
          'AggregateVersionRepo must belong to this System and owner release',
        );
      }
    }

    authenticateAggregateActor(
      systemId: string,
      props: Parameters<typeof authenticateAggregate>[0],
    ) {
      this.#requireRelease({ ...props, systemId });
      return runtime.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(
          provideReleaseLayer(release, authenticateAggregate(props)),
        ),
      );
    }

    validateAggregateActorSession(
      systemId: string,
      admission: IAggregateActorSessionAdmission,
    ) {
      this.#requireRelease({ ...admission, systemId });
      return runtime.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(validateNativeAggregateActorSession(admission)),
      );
    }

    validateAggregateAdmission(
      systemId: string,
      command: typeof AggregateAdmissionInputSchema.Type,
    ) {
      return runtime.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(
          Effect.gen({ self: this }, function* () {
            const decoded = yield* Schema.decodeUnknownEffect(
              AggregateAdmissionInputSchema,
            )(command, { onExcessProperty: 'error' });
            this.#requireRelease({ ...decoded, systemId });
            yield* validateNativeAggregateAdmission(decoded, runtime.system);
          }),
        ),
      );
    }

    async reconcileAggregateScheduleWake(
      key: Parameters<
        IAggregateOperations['reconcileAggregateScheduleWake']
      >[0],
    ): ReturnType<IAggregateOperations['reconcileAggregateScheduleWake']> {
      return ownerReply(
        this.#getAggregateVersionRepo(key).reconcileScheduleWake(),
      );
    }

    async awaitAggregateStartup(
      ...[key, ...args]: Parameters<
        IAggregateOperations['awaitAggregateStartup']
      >
    ): ReturnType<IAggregateOperations['awaitAggregateStartup']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.awaitStartup(...args));
    }

    async executeAggregateQuery(
      ...[key, ...args]: Parameters<
        IAggregateOperations['executeAggregateQuery']
      >
    ): ReturnType<IAggregateOperations['executeAggregateQuery']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.executeAggregateQuery(...args));
    }

    async checkAggregateSessionAccess(
      ...[key, ...args]: Parameters<
        IAggregateOperations['checkAggregateSessionAccess']
      >
    ): ReturnType<IAggregateOperations['checkAggregateSessionAccess']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.checkSessionAccess(...args));
    }

    async authorizeAggregateSession(
      ...[key, ...args]: Parameters<
        IAggregateOperations['authorizeAggregateSession']
      >
    ): ReturnType<IAggregateOperations['authorizeAggregateSession']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.authorizeAggregateSession(...args));
    }

    async readAggregateEvaluatedCommand(
      ...[key, ...args]: Parameters<
        IAggregateOperations['readAggregateEvaluatedCommand']
      >
    ): ReturnType<IAggregateOperations['readAggregateEvaluatedCommand']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.readEvaluatedCommand(...args));
    }

    async readAggregateStatelessActorSnapshot(
      ...[key, ...args]: Parameters<
        IAggregateOperations['readAggregateStatelessActorSnapshot']
      >
    ): ReturnType<IAggregateOperations['readAggregateStatelessActorSnapshot']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.readStatelessActorSnapshot(...args));
    }

    async readAggregatePage(
      ...[key, ...args]: Parameters<IAggregateOperations['readAggregatePage']>
    ): ReturnType<IAggregateOperations['readAggregatePage']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.readPage(...args));
    }

    async inspectAggregateInvocation(
      ...[key, ...args]: Parameters<
        IAggregateOperations['inspectAggregateInvocation']
      >
    ): ReturnType<IAggregateOperations['inspectAggregateInvocation']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.inspectInvocation(...args));
    }

    async inspectPendingAggregateInvocations(
      ...[key, ...args]: Parameters<
        IAggregateOperations['inspectPendingAggregateInvocations']
      >
    ): ReturnType<IAggregateOperations['inspectPendingAggregateInvocations']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.inspectPendingInvocations(...args));
    }

    async enqueueAggregateInvocation(
      ...[key, ...args]: Parameters<
        IAggregateOperations['enqueueAggregateInvocation']
      >
    ): ReturnType<IAggregateOperations['enqueueAggregateInvocation']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.enqueueInvocation(...args));
    }

    async inspectAggregatePinnedReads(
      ...[key, ...args]: Parameters<
        IAggregateOperations['inspectAggregatePinnedReads']
      >
    ): ReturnType<IAggregateOperations['inspectAggregatePinnedReads']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.inspectPinnedReads(...args));
    }

    async replayAggregateCommands(
      ...[key, ...args]: Parameters<
        IAggregateOperations['replayAggregateCommands']
      >
    ): ReturnType<IAggregateOperations['replayAggregateCommands']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.replayCommands(...args));
    }

    async subscribeAggregateSelection(
      ...[key, ...args]: Parameters<
        IAggregateOperations['subscribeAggregateSelection']
      >
    ): ReturnType<IAggregateOperations['subscribeAggregateSelection']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.subscribeSelection(...args));
    }

    async stopAggregateSelection(
      ...[key, ...args]: Parameters<
        IAggregateOperations['stopAggregateSelection']
      >
    ): ReturnType<IAggregateOperations['stopAggregateSelection']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.stopSelection(...args));
    }

    async catchupAggregateSelection(
      ...[key, ...args]: Parameters<
        IAggregateOperations['catchupAggregateSelection']
      >
    ): ReturnType<IAggregateOperations['catchupAggregateSelection']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.catchupSelection(...args));
    }

    async catchupAggregateCommands(
      ...[key, ...args]: Parameters<
        IAggregateOperations['catchupAggregateCommands']
      >
    ): ReturnType<IAggregateOperations['catchupAggregateCommands']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.catchupCommands(...args));
    }

    async readAggregateApi(
      ...[key, ...args]: Parameters<IAggregateOperations['readAggregateApi']>
    ): ReturnType<IAggregateOperations['readAggregateApi']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReadResult(repo.readReleaseApi(...args));
    }

    async deliverAggregateCommands(
      ...[key, ...args]: Parameters<
        IAggregateOperations['deliverAggregateCommands']
      >
    ): ReturnType<IAggregateOperations['deliverAggregateCommands']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.deliverCommands(...args));
    }

    async getAggregateEvaluatedCommand(
      ...[key, ...args]: Parameters<
        IAggregateOperations['getAggregateEvaluatedCommand']
      >
    ): ReturnType<IAggregateOperations['getAggregateEvaluatedCommand']> {
      const repo = this.#getAggregateVersionChain(key);
      return ownerReply(repo.getEvaluatedCommand(...args));
    }

    async getAggregateEvaluatedCommandPage(
      ...[key, ...args]: Parameters<
        IAggregateOperations['getAggregateEvaluatedCommandPage']
      >
    ): ReturnType<IAggregateOperations['getAggregateEvaluatedCommandPage']> {
      const repo = this.#getAggregateVersionChain(key);
      return ownerReply(repo.getEvaluatedCommandPage(...args));
    }

    async setAggregateActorSessionDemand(
      ...[key, ...args]: Parameters<
        IAggregateOperations['setAggregateActorSessionDemand']
      >
    ): ReturnType<IAggregateOperations['setAggregateActorSessionDemand']> {
      const repo = this.#getAggregateActorVersionRepo(key);
      return ownerReply(repo.setSessionDemand(...args));
    }

    async getAggregateActorInitializationStatus(
      ...[key, ...args]: Parameters<
        IAggregateOperations['getAggregateActorInitializationStatus']
      >
    ): ReturnType<
      IAggregateOperations['getAggregateActorInitializationStatus']
    > {
      const repo = this.#getAggregateActorVersionRepo(key);
      return ownerReply(repo.getInitializationStatus(...args));
    }

    async getAggregateActorSnapshot(
      ...[key, ...args]: Parameters<
        IAggregateOperations['getAggregateActorSnapshot']
      >
    ): ReturnType<IAggregateOperations['getAggregateActorSnapshot']> {
      const repo = this.#getAggregateActorVersionRepo(key);
      return ownerReply(repo.getSnapshot(...args));
    }

    async inspectAggregateActorPinnedReads(
      ...[key, ...args]: Parameters<
        IAggregateOperations['inspectAggregateActorPinnedReads']
      >
    ): ReturnType<IAggregateOperations['inspectAggregateActorPinnedReads']> {
      const repo = this.#getAggregateActorVersionRepo(key);
      return ownerReply(repo.inspectPinnedReads(...args));
    }

    async preflightAggregateVersionRepo(
      key: Parameters<typeof AggregateVersionRepo.getRepo>[0]['key'],
    ) {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.preflightStorage());
    }

    async preflightAggregateVersionChain(
      key: Parameters<typeof AggregateVersionChain.getRepo>[0]['key'],
    ) {
      const repo = this.#getAggregateVersionChain(key);
      return ownerReply(repo.preflightStorage());
    }

    async preflightAggregateVersionArchive(
      key: Parameters<typeof AggregateVersionArchive.getRepo>[0]['key'],
    ) {
      const repo = this.#getAggregateVersionArchive(key);
      return ownerReply(repo.preflightStorage());
    }

    async preflightAggregateActorVersionRepo(
      key: Parameters<typeof AggregateActorVersionRepo.getRepo>[0]['key'],
    ) {
      const repo = this.#getAggregateActorVersionRepo(key);
      return ownerReply(repo.preflightStorage());
    }

    async getAggregateVersionRepoTableRows(
      ...[key, ...args]: Parameters<
        IAggregateOperations['getAggregateVersionRepoTableRows']
      >
    ): ReturnType<IAggregateOperations['getAggregateVersionRepoTableRows']> {
      const repo = this.#getAggregateVersionRepo(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async getAggregateVersionChainTableRows(
      ...[key, ...args]: Parameters<
        IAggregateOperations['getAggregateVersionChainTableRows']
      >
    ): ReturnType<IAggregateOperations['getAggregateVersionChainTableRows']> {
      const repo = this.#getAggregateVersionChain(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async getAggregateVersionArchiveTableRows(
      ...[key, ...args]: Parameters<
        IAggregateOperations['getAggregateVersionArchiveTableRows']
      >
    ): ReturnType<IAggregateOperations['getAggregateVersionArchiveTableRows']> {
      const repo = this.#getAggregateVersionArchive(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async wakeAggregateActorSchedules(
      ...[key]: Parameters<IAggregateOperations['wakeAggregateActorSchedules']>
    ): ReturnType<IAggregateOperations['wakeAggregateActorSchedules']> {
      const repo = this.#getAggregateActorVersionRepo(key);
      return ownerReply(repo.wakeActorSchedules());
    }

    async getAggregateActorVersionRepoTableRows(
      ...[key, ...args]: Parameters<
        IAggregateOperations['getAggregateActorVersionRepoTableRows']
      >
    ): ReturnType<
      IAggregateOperations['getAggregateActorVersionRepoTableRows']
    > {
      const repo = this.#getAggregateActorVersionRepo(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    #getAggregateVersionRepo(
      key: Parameters<typeof AggregateVersionRepo.getRepo>[0]['key'],
    ) {
      this.#requireRelease(key);
      return Effect.runSync(AggregateVersionRepo.getRepo({ key }));
    }

    #getAggregateVersionChain(
      key: Parameters<typeof AggregateVersionChain.getRepo>[0]['key'],
    ) {
      this.#requireRelease(key);
      return Effect.runSync(AggregateVersionChain.getRepo({ key }));
    }

    #getAggregateVersionArchive(
      key: Parameters<typeof AggregateVersionArchive.getRepo>[0]['key'],
    ) {
      this.#requireRelease(key);
      return Effect.runSync(AggregateVersionArchive.getRepo({ key }));
    }

    #getAggregateActorVersionRepo(
      key: Parameters<typeof AggregateActorVersionRepo.getRepo>[0]['key'],
    ) {
      this.#requireRelease(key);
      return Effect.runSync(AggregateActorVersionRepo.getRepo({ key }));
    }
  }
  return {
    AggregateReleaseWorker,
    AggregateVersionRepo,
    AggregateVersionChain,
    AggregateVersionArchive,
    AggregateActorVersionRepo,
  };
}
