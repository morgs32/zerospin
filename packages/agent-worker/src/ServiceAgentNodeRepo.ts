import { getSelectedAgentRelease } from '@zerospin/core/agent/getAgentRelease';
import type {
  IEncodedCommand,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { getServiceAgentInstallation } from '@zerospin/system-worker/agentNodeRepo/agentInstallation';
import { readAgentMaterializedTables } from '@zerospin/system-worker/agentNodeRepo/agentMaterializedTables';
import {
  agentNodeOperation,
  type IAgentNodeSubscriber,
  type IExpectedAgentInstallation,
} from '@zerospin/system-worker/agentNodeRepo/agentNodeRuntimeTypes';
import { bindRepoNamespace } from '@zerospin/system-worker/makeDORepo/bindRepoNamespace';
import {
  agentWorkerConfig,
  requireAgentWorkerConfig,
} from '@zerospin/system-worker/makeDORepo/makeDORepo';
import { makeFanoutSubscriber } from '@zerospin/system-worker/makeFanoutSubscriber/makeFanoutSubscriber';
import { makeMigratableDORepo } from '@zerospin/system-worker/makeMigratableDORepo/makeMigratableDORepo';
import { makeWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import { getServiceVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import type { ServiceAgentVersionRepos } from '@zerospin/system-worker/repoServices/ServiceAgentVersionRepos';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import { serviceAgentNodeRepoMigratableDORepoConfig } from '@zerospin/system-worker/ServiceAgentNodeRepo/serviceAgentNodeRepoMigratableDORepoConfig';
import { serviceAgentVersionChainNameUtils } from '@zerospin/system-worker/ServiceAgentVersionChain/serviceAgentVersionChainName';
import { serviceAgentVersionRepoNameUtils } from '@zerospin/system-worker/ServiceAgentVersionRepo/serviceAgentVersionRepoName';
import { serviceChainNameUtils } from '@zerospin/system-worker/ServiceChain/serviceChainName';
import type {} from '@zerospin/system-worker/SystemRepo/registerRepo/systemRepoNamespaces';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Struct from 'effect/Struct';

import { makeServiceAgentNodeRuntime } from './runtime/makeServiceAgentNodeRuntime.js';
import { readPublishedOwnerIndex } from './runtime/readPublishedOwnerIndex.js';

const getSnapshotRepo: Context.Service.Shape<
  typeof ServiceAgentVersionRepos
>['getRepo'] = bindRepoNamespace(
  serviceAgentVersionRepoNameUtils,
  'SERVICE_AGENT_VERSION_REPO',
);
const getHistoryChain = bindRepoNamespace(
  serviceAgentVersionChainNameUtils,
  'SERVICE_AGENT_VERSION_CHAIN',
);
const getChain = bindRepoNamespace(serviceChainNameUtils, 'SERVICE_CHAIN');

/** Own one named Agent's selected materialization, one-shot wakes and exact pending command delivery. */
export class ServiceAgentNodeRepo extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    readMaterializedTables: readAgentMaterializedTables,
    getAgentInstallation: getServiceAgentInstallation,
    repoType: 'ServiceAgentNodeRepo',
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'SERVICE_AGENT_NODE_REPO',
    migratableDORepoConfig: serviceAgentNodeRepoMigratableDORepoConfig,
  },
) {
  get #config() {
    return requireAgentWorkerConfig(this[agentWorkerConfig]);
  }
  readonly wakeRegistry = makeWakeRegistry<unknown>({
    storage: this.ctx.storage,
  });
  readonly #agentRelease = getSelectedAgentRelease(
    this.#config.system.serviceAgents[this.key.serviceName]?.[
      this.key.agentName
    ],
  );
  readonly #release =
    this.#agentRelease === undefined
      ? undefined
      : this.#config.system.services[this.#agentRelease.serviceName]?.releases[
          this.#agentRelease.serviceVersion
        ];

  get #sourceKey() {
    const release = this.#release;
    const agent = this.#agentRelease;
    if (release === undefined || agent === undefined) {
      throw makeZerospinError('agent-owner-unavailable');
    }
    return {
      ...this.key,
      serviceVersion: release.version,
      agentVersion: agent.agentVersion,
    };
  }
  readonly #runtime = makeServiceAgentNodeRuntime({
    db: this.db,
    agentRelease: this.#agentRelease,
    installation: Effect.runSync(
      getServiceAgentInstallation(this.key, this.#config.system),
    ),
    ownerRelease: this.#release,
    wakeRegistry: this.wakeRegistry,
    captureSnapshot: () =>
      agentNodeOperation(
        Effect.gen({ self: this }, function* () {
          const repo = yield* getSnapshotRepo({ key: this.#sourceKey });
          yield* Effect.promise(() => repo.finishEnrollment()).pipe(
            Effect.flatMap(readRpcEnvelope),
          );
          return yield* Effect.promise(() => repo.getNodeSnapshot()).pipe(
            Effect.flatMap(readRpcEnvelope),
          );
        }),
      ),
    subscribe: () =>
      agentNodeOperation(
        Effect.gen({ self: this }, function* () {
          const through = yield* readPublishedOwnerIndex(
            getServiceVersionChain({ key: this.#sourceKey }),
          );
          yield* Effect.promise(() =>
            this.nodeFanoutSubscriber(this.#sourceKey).subscribe(through),
          ).pipe(Effect.flatMap(readRpcEnvelope));
        }),
      ),
    catchup: () =>
      agentNodeOperation(
        Effect.gen({ self: this }, function* () {
          const through = yield* readPublishedOwnerIndex(
            getServiceVersionChain({ key: this.#sourceKey }),
          );
          yield* Effect.promise(() =>
            this.nodeFanoutSubscriber(this.#sourceKey).catchup(through),
          ).pipe(Effect.flatMap(readRpcEnvelope));
        }),
      ),
    activateAgentVersion: agentVersion =>
      agentNodeOperation(
        Effect.gen({ self: this }, function* () {
          const catalog = this.env.SYSTEM_REPO.getByName('system');
          const accepted = yield* Effect.promise(() =>
            catalog.getAcceptedSystemSpec(),
          ).pipe(Effect.flatMap(readRpcEnvelope));
          if (
            accepted?.serviceAgents[this.key.serviceName]?.[this.key.agentName]
              ?.agentVersion !== agentVersion
          ) {
            return yield* makeZerospinError(
              'agent-node-producer-version-conflict',
            );
          }
          const chain = yield* getChain({
            key: {
              systemId: this.key.systemId,
              serviceName: this.key.serviceName,
            },
          });
          const version = { agentName: this.key.agentName, agentVersion };
          yield* Effect.promise(() => chain.activateAgentVersion(version)).pipe(
            Effect.flatMap(readRpcEnvelope),
          );
        }),
      ),
    admit: delivery =>
      agentNodeOperation(
        Effect.gen({ self: this }, function* () {
          const command: IEncodedCommand<IServiceCommand> = {
            ...Struct.omit(delivery, ['pushIndex']),
            serviceName: this.key.serviceName,
            kind: 'agent',
            agentName: this.key.agentName,
          };
          const chain = yield* getChain({
            key: {
              systemId: this.key.systemId,
              serviceName: this.key.serviceName,
            },
          });
          const progress = yield* Effect.promise(() =>
            chain.admitFromServiceAgentNode({
              source: {
                systemId: this.key.systemId,
                serviceName: this.key.serviceName,
                agentName: this.key.agentName,
              },
              pushIndex: delivery.pushIndex,
              command,
            }),
          ).pipe(Effect.flatMap(readRpcEnvelope));
          if (
            progress.agentVersion !== delivery.agentVersion ||
            !Number.isSafeInteger(progress.acknowledgedPushIndex) ||
            progress.acknowledgedPushIndex < delivery.pushIndex
          ) {
            return yield* makeZerospinError(
              'command-delivery-checkpoint-invalid',
            );
          }
        }),
      ),
  });

  override onAlarm(): Promise<void> {
    return this.#config.managedRuntime.runPromise(
      runWorkerInvocation(this.wakeRegistry.run()),
    );
  }

  override onRepoStartup(removedAgentVersion?: number) {
    return agentNodeOperation(
      removedAgentVersion === undefined
        ? this.wakeRegistry.reconcile()
        : this.#runtime
            .initialize(false, null, removedAgentVersion)
            .pipe(Effect.asVoid),
    );
  }

  initialize(
    retryFailed = false,
    expectedBinding?: IExpectedAgentInstallation,
    removedAgentVersion?: number,
  ) {
    return this.#config.managedRuntime.runPromise(
      agentNodeOperation(
        this.#runtime.initialize(
          retryFailed,
          expectedBinding,
          removedAgentVersion,
        ),
      ).pipe(makeWorkerRpcEnvelope),
    );
  }

  nodeFanoutSubscriber(
    sourceKey: Parameters<typeof serviceAgentVersionChainNameUtils.makeName>[0],
  ): IAgentNodeSubscriber {
    if (
      Object.keys(this.#sourceKey).some(
        field =>
          Reflect.get(sourceKey, field) !== Reflect.get(this.#sourceKey, field),
      )
    ) {
      throw makeZerospinError('fanout-source-key-mismatch');
    }
    const { agentVersion, serviceVersion } = sourceKey;
    const readyVersion = this.#runtime.getReadyAgentVersion();
    return makeFanoutSubscriber({
      RpcTarget,
      managedRuntime: this.#config.managedRuntime,
      encodeRpcOutcome: makeWorkerRpcEnvelope,
      name: 'nodeFanout',
      sourceKey,
      key: this.#sourceKey,
      getRepo: getHistoryChain,
      getCurrentIndex: this.#runtime.getCurrentIndex,
      receive: delivery =>
        agentNodeOperation(
          this.#runtime.receive(
            { agentVersion, serviceVersion },
            readyVersion,
            delivery,
          ),
        ),
    });
  }
}
