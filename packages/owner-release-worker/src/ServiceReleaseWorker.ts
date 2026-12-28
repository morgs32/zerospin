import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { PREPARE_SERVICE_REPLAY_PATH } from '@zerospin/core/system/ownerReleaseDeployment';
import type {
  IOriginalDeliveryWorker,
  IServiceOperations,
} from '@zerospin/system-worker/ownerOperations/ownerReleaseWorkerBindings';
import {
  validateNativeServiceActorSession,
  type IServiceActorSessionAdmission,
} from '@zerospin/system-worker/ownerOperations/validateNativeActorSession';
import {
  ServiceAdmissionInputSchema,
  validateNativeServiceAdmission,
} from '@zerospin/system-worker/ownerOperations/validateReleaseAdmission';
import { makeWorkerRpcEnvelope } from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import { ServiceActorVersionArchive } from '@zerospin/system-worker/ServiceActorVersionArchive/ServiceActorVersionArchive';
import { ServiceActorVersionChain } from '@zerospin/system-worker/ServiceActorVersionChain/ServiceActorVersionChain';
import { ServiceActorVersionRepo } from '@zerospin/system-worker/ServiceActorVersionRepo/ServiceActorVersionRepo';
import { admitService } from '@zerospin/system-worker/ServiceApi/admit/admitService/admitService';
import {
  prepareServiceReplaySource,
  ServiceReplaySourceRequestSchema,
} from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import { ServiceVersionArchive } from '@zerospin/system-worker/ServiceVersionArchive/ServiceVersionArchive';
import { ServiceVersionChain } from '@zerospin/system-worker/ServiceVersionChain/ServiceVersionChain';
import { serviceVersionRepoNameUtils } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoName';
import {
  getHostedReleaseIdentity,
  resolveReleaseSystemId,
} from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { deserialize } from 'capnweb';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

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
import { ownerReply } from './ownerReply.js';
import { ServiceVersionRepo } from './ServiceVersionRepo/ServiceVersionRepo.js';

export type { IOwnerReleaseWorkerConfig } from './ownerReleaseRuntime.js';

const decodeReplayRequest = Schema.decodeUnknownSync(
  ServiceReplaySourceRequestSchema,
);

/** Bind the authored release to its Worker and Durable Object exports. */
export function makeServiceReleaseWorker(
  release: IAnyServiceRelease,
  config: IOwnerReleaseWorkerConfig,
  builds?: Readonly<Record<string, IAnyServiceRelease>>,
): {
  ServiceReleaseWorker: new (
    ...args: ConstructorParameters<typeof WorkerEntrypoint<Cloudflare.Env>>
  ) => WorkerEntrypoint &
    IServiceOperations &
    IOriginalDeliveryWorker & {
      getHostedReleaseIdentity(): ReturnType<typeof getHostedReleaseIdentity>;
      fetch(request: Request): Promise<Response>;
      getOwnerReleaseDeclaration(): Promise<
        ReturnType<typeof readOwnerReleaseDeclaration>
      >;
      getOwnerReleaseIdentity(): Promise<
        NonNullable<ReturnType<typeof readOwnerReleaseIdentity>>
      >;
    };
  ServiceVersionRepo: typeof ServiceVersionRepo;
  ServiceVersionChain: typeof ServiceVersionChain;
  ServiceVersionArchive: typeof ServiceVersionArchive;
  ServiceActorVersionRepo: typeof ServiceActorVersionRepo;
  ServiceActorVersionChain: typeof ServiceActorVersionChain;
  ServiceActorVersionArchive: typeof ServiceActorVersionArchive;
} {
  const expectedRelease = {
    serviceName: release.name,
    serviceVersion: release.version,
  };
  const availableBuilds =
    builds === undefined ? undefined : new Map(Object.entries(builds));
  const runtime = configureOwnerReleaseRuntime(
    config,
    release,
    availableBuilds,
  );
  class ServiceReleaseWorker extends WorkerEntrypoint {
    declare protected readonly env: Cloudflare.Env & {
      SERVICE_VERSION_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & Pick<ServiceVersionRepo, 'deliverCommands'>
      >;
    };

    getHostedReleaseIdentity() {
      return getHostedReleaseIdentity(expectedRelease);
    }

    async getOwnerReleaseIdentity() {
      const identity = readOwnerReleaseIdentity(
        config,
        expectedRelease,
        await resolveReleaseSystemId(),
      );
      if (identity === undefined) {
        throw new Error('owner-release-worker-identity-invalid');
      }
      return identity;
    }

    async getOwnerReleaseDeclaration() {
      return readOwnerReleaseDeclaration(
        await this.getOwnerReleaseIdentity(),
        release,
      );
    }

    override async fetch(request: Request) {
      return handleOwnerReleaseRequest(
        request,
        readOwnerReleaseIdentity(
          config,
          expectedRelease,
          await resolveReleaseSystemId(),
        ),
        release,
        runtime,
        async (request, pathname) => {
          if (pathname !== PREPARE_SERVICE_REPLAY_PATH) {
            return new Response(null, { status: 404 });
          }
          let input: ReturnType<typeof decodeReplayRequest>;
          try {
            input = decodeReplayRequest(deserialize(await request.text()), {
              onExcessProperty: 'error',
            });
          } catch {
            return Response.json(
              { code: 'service-replay-adapter-request-invalid' },
              { status: 400 },
            );
          }
          return encodeReplayPreparation(
            prepareServiceReplaySource(release, input),
            'service-replay-adapter-source-failed',
          );
        },
        availableBuilds,
      );
    }

    async #requireRelease(key: {
      systemId: string;
      serviceName: string;
      serviceVersion: number;
    }) {
      if (
        key.systemId !== (await this.getOwnerReleaseIdentity()).systemId ||
        key.serviceName !== release.name ||
        key.serviceVersion !== release.version
      ) {
        throw new Error(
          'ServiceVersionRepo must belong to this System and owner release',
        );
      }
    }

    async authenticateServiceActor(
      systemId: string,
      props: Parameters<typeof admitService>[0],
    ) {
      await this.#requireRelease({ ...props, systemId });
      return runtime.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(
          provideReleaseLayer(release, admitService(props)),
        ),
      );
    }

    async validateServiceActorSession(
      systemId: string,
      admission: IServiceActorSessionAdmission,
    ) {
      await this.#requireRelease({ ...admission, systemId });
      return runtime.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(validateNativeServiceActorSession(admission)),
      );
    }

    validateServiceAdmission(
      systemId: string,
      command: typeof ServiceAdmissionInputSchema.Type,
    ) {
      return runtime.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(
          Effect.gen({ self: this }, function* () {
            const decoded = yield* Schema.decodeUnknownEffect(
              ServiceAdmissionInputSchema,
            )(command, { onExcessProperty: 'error' });
            yield* Effect.promise(() =>
              this.#requireRelease({ ...decoded, systemId }),
            );
            yield* validateNativeServiceAdmission(decoded, runtime.system);
          }),
        ),
      );
    }

    async awaitServiceStartup(
      ...[key, ...args]: Parameters<IServiceOperations['awaitServiceStartup']>
    ): ReturnType<IServiceOperations['awaitServiceStartup']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.awaitStartup(...args));
    }

    async executeServiceQuery(
      ...[key, ...args]: Parameters<IServiceOperations['executeServiceQuery']>
    ): ReturnType<IServiceOperations['executeServiceQuery']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.executeServiceQuery(...args));
    }

    async checkServiceSessionAccess(
      ...[key, ...args]: Parameters<
        IServiceOperations['checkServiceSessionAccess']
      >
    ): ReturnType<IServiceOperations['checkServiceSessionAccess']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.checkSessionAccess(...args));
    }

    async authorizeServiceSession(
      ...[key, ...args]: Parameters<
        IServiceOperations['authorizeServiceSession']
      >
    ): ReturnType<IServiceOperations['authorizeServiceSession']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.authorizeServiceSession(...args));
    }

    async awaitServiceEvaluatedCommand(
      ...[key, ...args]: Parameters<
        IServiceOperations['awaitServiceEvaluatedCommand']
      >
    ): ReturnType<IServiceOperations['awaitServiceEvaluatedCommand']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.awaitEvaluatedCommand(...args));
    }

    async readServicePage(
      ...[key, ...args]: Parameters<IServiceOperations['readServicePage']>
    ): ReturnType<IServiceOperations['readServicePage']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.readPage(...args));
    }

    async inspectServiceInvocation(
      ...[key, ...args]: Parameters<
        IServiceOperations['inspectServiceInvocation']
      >
    ): ReturnType<IServiceOperations['inspectServiceInvocation']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.inspectInvocation(...args));
    }

    async inspectPendingServiceInvocations(
      ...[key, ...args]: Parameters<
        IServiceOperations['inspectPendingServiceInvocations']
      >
    ): ReturnType<IServiceOperations['inspectPendingServiceInvocations']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.inspectPendingInvocations(...args));
    }

    async enqueueServiceInvocation(
      ...[key, ...args]: Parameters<
        IServiceOperations['enqueueServiceInvocation']
      >
    ): ReturnType<IServiceOperations['enqueueServiceInvocation']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.enqueueInvocation(...args));
    }

    async inspectServicePinnedReads(
      ...[key, ...args]: Parameters<
        IServiceOperations['inspectServicePinnedReads']
      >
    ): ReturnType<IServiceOperations['inspectServicePinnedReads']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.inspectPinnedReads(...args));
    }

    async replayServiceCommands(
      ...[key, ...args]: Parameters<IServiceOperations['replayServiceCommands']>
    ): ReturnType<IServiceOperations['replayServiceCommands']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.replayCommands(...args));
    }

    async subscribeServiceSelection(
      ...[key, ...args]: Parameters<
        IServiceOperations['subscribeServiceSelection']
      >
    ): ReturnType<IServiceOperations['subscribeServiceSelection']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.subscribeSelection(...args));
    }

    async catchupServiceSelection(
      ...[key, ...args]: Parameters<
        IServiceOperations['catchupServiceSelection']
      >
    ): ReturnType<IServiceOperations['catchupServiceSelection']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.catchupSelection(...args));
    }

    async catchupServiceCommands(
      ...[key, ...args]: Parameters<
        IServiceOperations['catchupServiceCommands']
      >
    ): ReturnType<IServiceOperations['catchupServiceCommands']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.catchupCommands(...args));
    }

    async readServiceApi(
      ...[key, ...args]: Parameters<IServiceOperations['readServiceApi']>
    ): ReturnType<IServiceOperations['readServiceApi']> {
      const repo = await this.#getServiceVersionRepo(key);
      using reply: Awaited<ReturnType<IServiceOperations['readServiceApi']>> &
        Disposable = await repo.readReleaseApi(...args);
      return { result: reply.result };
    }

    async deliverServiceCommands(
      ...[key, ...args]: Parameters<
        IOriginalDeliveryWorker['deliverServiceCommands']
      >
    ): ReturnType<IOriginalDeliveryWorker['deliverServiceCommands']> {
      await this.#requireRelease(key);
      const name = Effect.runSync(serviceVersionRepoNameUtils.makeName(key));
      const namespace: DurableObjectNamespace<
        Rpc.DurableObjectBranded & Pick<ServiceVersionRepo, 'deliverCommands'>
      > = this.env.SERVICE_VERSION_REPO;
      return ownerReply(namespace.getByName(name).deliverCommands(...args));
    }

    async readServiceActorResource(
      ...[key, ...args]: Parameters<
        IServiceOperations['readServiceActorResource']
      >
    ): ReturnType<IServiceOperations['readServiceActorResource']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.readActorResource(...args));
    }

    async getServiceEvaluatedCommand(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceEvaluatedCommand']
      >
    ): ReturnType<IServiceOperations['getServiceEvaluatedCommand']> {
      const repo = await this.#getServiceVersionChain(key);
      return ownerReply(repo.getEvaluatedCommand(...args));
    }

    async getServiceEvaluatedCommandPage(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceEvaluatedCommandPage']
      >
    ): ReturnType<IServiceOperations['getServiceEvaluatedCommandPage']> {
      const repo = await this.#getServiceVersionChain(key);
      return ownerReply(repo.getEvaluatedCommandPage(...args));
    }

    async retireServiceAgentSubscription(
      ...[key, ...args]: Parameters<
        IServiceOperations['retireServiceAgentSubscription']
      >
    ): ReturnType<IServiceOperations['retireServiceAgentSubscription']> {
      const repo = await this.#getServiceVersionChain(key);
      return ownerReply(repo.retireAgentSubscription(...args));
    }

    async enrollServiceAgent(
      ...[key, ...args]: Parameters<IServiceOperations['enrollServiceAgent']>
    ): ReturnType<IServiceOperations['enrollServiceAgent']> {
      const repo = await this.#getServiceVersionChain(key);
      return ownerReply(repo.enrollAgentFromImportedCheckpoint(...args));
    }

    async getServiceActorInitializationStatus(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceActorInitializationStatus']
      >
    ): ReturnType<IServiceOperations['getServiceActorInitializationStatus']> {
      const repo = await this.#getServiceActorVersionRepo(key);
      return ownerReply(repo.getInitializationStatus(...args));
    }

    async getServiceActorSnapshot(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceActorSnapshot']
      >
    ): ReturnType<IServiceOperations['getServiceActorSnapshot']> {
      const repo = await this.#getServiceActorVersionRepo(key);
      return ownerReply(repo.getSnapshot(...args));
    }

    async inspectServiceActorPinnedReads(
      ...[key, ...args]: Parameters<
        IServiceOperations['inspectServiceActorPinnedReads']
      >
    ): ReturnType<IServiceOperations['inspectServiceActorPinnedReads']> {
      const repo = await this.#getServiceActorVersionRepo(key);
      return ownerReply(repo.inspectPinnedReads(...args));
    }

    async getServiceBrowserCommands(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceBrowserCommands']
      >
    ): ReturnType<IServiceOperations['getServiceBrowserCommands']> {
      const repo = await this.#getServiceActorVersionChain(key);
      return ownerReply(repo.getBrowserCommands(...args));
    }

    async preflightServiceVersionRepo(
      key: Parameters<typeof ServiceVersionRepo.getRepo>[0]['key'],
    ) {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.preflightStorage());
    }

    async preflightServiceVersionChain(
      key: Parameters<typeof ServiceVersionChain.getRepo>[0]['key'],
    ) {
      const repo = await this.#getServiceVersionChain(key);
      return ownerReply(repo.preflightStorage());
    }

    async preflightServiceVersionArchive(
      key: Parameters<typeof ServiceVersionArchive.getRepo>[0]['key'],
    ) {
      const repo = await this.#getServiceVersionArchive(key);
      return ownerReply(repo.preflightStorage());
    }

    async preflightServiceActorVersionRepo(
      key: Parameters<typeof ServiceActorVersionRepo.getRepo>[0]['key'],
    ) {
      const repo = await this.#getServiceActorVersionRepo(key);
      return ownerReply(repo.preflightStorage());
    }

    async preflightServiceActorVersionChain(
      key: Parameters<typeof ServiceActorVersionChain.getRepo>[0]['key'],
    ) {
      const repo = await this.#getServiceActorVersionChain(key);
      return ownerReply(repo.preflightStorage());
    }

    async preflightServiceActorVersionArchive(
      key: Parameters<typeof ServiceActorVersionArchive.getRepo>[0]['key'],
    ) {
      const repo = await this.#getServiceActorVersionArchive(key);
      return ownerReply(repo.preflightStorage());
    }

    async getServiceVersionRepoTableRows(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceVersionRepoTableRows']
      >
    ): ReturnType<IServiceOperations['getServiceVersionRepoTableRows']> {
      const repo = await this.#getServiceVersionRepo(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async getServiceVersionChainTableRows(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceVersionChainTableRows']
      >
    ): ReturnType<IServiceOperations['getServiceVersionChainTableRows']> {
      const repo = await this.#getServiceVersionChain(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async getServiceVersionArchiveTableRows(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceVersionArchiveTableRows']
      >
    ): ReturnType<IServiceOperations['getServiceVersionArchiveTableRows']> {
      const repo = await this.#getServiceVersionArchive(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async getServiceActorVersionRepoTableRows(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceActorVersionRepoTableRows']
      >
    ): ReturnType<IServiceOperations['getServiceActorVersionRepoTableRows']> {
      const repo = await this.#getServiceActorVersionRepo(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async getServiceActorVersionChainTableRows(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceActorVersionChainTableRows']
      >
    ): ReturnType<IServiceOperations['getServiceActorVersionChainTableRows']> {
      const repo = await this.#getServiceActorVersionChain(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async getServiceActorVersionArchiveTableRows(
      ...[key, ...args]: Parameters<
        IServiceOperations['getServiceActorVersionArchiveTableRows']
      >
    ): ReturnType<
      IServiceOperations['getServiceActorVersionArchiveTableRows']
    > {
      const repo = await this.#getServiceActorVersionArchive(key);
      return ownerReply(repo.getRepoTableRows(...args));
    }

    async #getServiceVersionRepo(
      key: Parameters<typeof ServiceVersionRepo.getRepo>[0]['key'],
    ): Promise<
      ReturnType<
        Cloudflare.IDORepoNamespaces['SERVICE_VERSION_REPO']['getByName']
      >
    > {
      await this.#requireRelease(key);
      return Effect.runSync(ServiceVersionRepo.getRepo({ key }));
    }

    async #getServiceVersionChain(
      key: Parameters<typeof ServiceVersionChain.getRepo>[0]['key'],
    ) {
      await this.#requireRelease(key);
      return Effect.runSync(ServiceVersionChain.getRepo({ key }));
    }

    async #getServiceVersionArchive(
      key: Parameters<typeof ServiceVersionArchive.getRepo>[0]['key'],
    ) {
      await this.#requireRelease(key);
      return Effect.runSync(ServiceVersionArchive.getRepo({ key }));
    }

    async #getServiceActorVersionRepo(
      key: Parameters<typeof ServiceActorVersionRepo.getRepo>[0]['key'],
    ) {
      await this.#requireRelease(key);
      return Effect.runSync(ServiceActorVersionRepo.getRepo({ key }));
    }

    async #getServiceActorVersionChain(
      key: Parameters<typeof ServiceActorVersionChain.getRepo>[0]['key'],
    ) {
      await this.#requireRelease(key);
      return Effect.runSync(ServiceActorVersionChain.getRepo({ key }));
    }

    async #getServiceActorVersionArchive(
      key: Parameters<typeof ServiceActorVersionArchive.getRepo>[0]['key'],
    ) {
      await this.#requireRelease(key);
      return Effect.runSync(ServiceActorVersionArchive.getRepo({ key }));
    }
  }
  return {
    ServiceReleaseWorker,
    ServiceVersionRepo:
      availableBuilds === undefined
        ? ServiceVersionRepo
        : class extends ServiceVersionRepo {
            protected override readonly builds = availableBuilds;
          },
    ServiceVersionChain,
    ServiceVersionArchive,
    ServiceActorVersionRepo,
    ServiceActorVersionChain,
    ServiceActorVersionArchive,
  };
}
