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
import { makeMigratableDORepo } from '@zerospin/system-worker/makeMigratableDORepo/makeMigratableDORepo';
import { makeWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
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
import { DurableObject } from 'cloudflare:workers';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Struct from 'effect/Struct';

import { checkAgentInstallation } from './runtime/checkAgentInstallation.js';
import { makeAgentNodeSubscriber } from './runtime/makeAgentNodeSubscriber.js';
import { makeServiceAgentNodeRuntime } from './runtime/makeServiceAgentNodeRuntime.js';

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
  readonly wakeRegistry = makeWakeRegistry(this.repoAlarms);
  readonly #agentRelease =
    this.#config.system.services[this.key.serviceName]?.agents?.[
      this.key.agentName
    ];
  readonly #release =
    this.#agentRelease === undefined
      ? undefined
      : this.#config.system.services[this.key.serviceName]?.releases[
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
    installation: getServiceAgentInstallation(this.key, this.#config.system),
    ownerRelease: this.#release,
    checkInstallation: installation =>
      checkAgentInstallation({
        repoType: 'ServiceAgentNodeRepo',
        repoName: this.name,
        schema: this.schema,
        agentName: this.key.agentName,
        installation,
        readSelections: () =>
          this.env.SYSTEM_REPO.getByName(
            'system',
          ).getSelectedServiceAgentInstallations(this.key.serviceName),
      }),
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
    subscribe: currentIndex =>
      agentNodeOperation(
        Effect.gen({ self: this }, function* () {
          const key = this.#sourceKey;
          const chain = yield* getHistoryChain({ key });
          yield* Effect.promise(async () => {
            using fanout = await chain.nodeFanout;
            return await fanout.subscribe({ ...key, currentIndex });
          }).pipe(Effect.flatMap(readRpcEnvelope));
        }),
      ),
    activateAgentVersion: agentVersion =>
      agentNodeOperation(
        Effect.gen({ self: this }, function* () {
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
          const command = {
            ...Struct.omit(delivery, ['pushIndex']),
            serviceName: this.key.serviceName,
            kind: 'agent' as const,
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

  override onRepoStartup(removedAgentVersion?: number) {
    return agentNodeOperation(
      removedAgentVersion === undefined
        ? this.wakeRegistry.reconcile()
        : Effect.promise(() =>
            this.#config.managedRuntime.runPromise(
              this.#runtime.initialize(false, null, removedAgentVersion),
            ),
          ).pipe(Effect.asVoid),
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
    const agentVersion = this.#runtime.getReadyAgentVersion();
    return makeAgentNodeSubscriber(sourceKey, this.#sourceKey, delivery =>
      this.#config.managedRuntime.runPromise(
        agentNodeOperation(
          this.#runtime.receive({ agentVersion, delivery }),
        ).pipe(makeWorkerRpcEnvelope),
      ),
    );
  }
}
