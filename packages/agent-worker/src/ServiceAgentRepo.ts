import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { getServiceAgentInstallation } from '@zerospin/system-worker/agentRepo/agentInstallation';
import { readAgentMaterializedTables } from '@zerospin/system-worker/agentRepo/agentMaterializedTables';
import {
  agentOperation,
  type IExpectedAgentInstallation,
} from '@zerospin/system-worker/agentRepo/agentRuntimeTypes';
import { bindRepoNamespace } from '@zerospin/system-worker/makeDORepo/bindRepoNamespace';
import {
  agentWorkerConfig,
  requireAgentWorkerConfig,
} from '@zerospin/system-worker/makeDORepo/makeDORepo';
import { preflightRepoStorage } from '@zerospin/system-worker/makeMigratableDORepo/initializeMigratableSchema';
import { makeMigratableDORepo } from '@zerospin/system-worker/makeMigratableDORepo/makeMigratableDORepo';
import { makeRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { makeWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import { getServiceVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { AgentProjectionReceiver } from '@zerospin/system-worker/projection/AgentProjectionReceiver';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import { serviceAgentRepoMigratableDORepoConfig } from '@zerospin/system-worker/ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig';
import { serviceChainNameUtils } from '@zerospin/system-worker/ServiceChain/serviceChainName';
import type { IEvaluatedServiceCommand } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';
import { getServiceVersionRepo } from '@zerospin/system-worker/ServiceVersionRepo/getServiceVersionRepo';
import type {} from '@zerospin/system-worker/SystemRepo/registerRepo/systemRepoNamespaces';
import { DurableObject } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Struct from 'effect/Struct';
import { isEqual } from 'es-toolkit';

import { checkAgentInstallation } from './runtime/checkAgentInstallation.js';
import { makeServiceAgentRuntime } from './runtime/makeServiceAgentRuntime.js';

const getChain = bindRepoNamespace(serviceChainNameUtils, 'SERVICE_CHAIN');

/** Own one named Agent's committed projection, deadlines and exact pending command delivery. */
export class ServiceAgentRepo extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    readMaterializedTables: readAgentMaterializedTables,
    getAgentInstallation: getServiceAgentInstallation,
    repoType: 'ServiceAgentRepo',
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'SERVICE_AGENT_REPO',
    migratableDORepoConfig: serviceAgentRepoMigratableDORepoConfig,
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

  get #sourceKey() {
    const agent = this.#agentRelease;
    if (!agent) throw makeZerospinError('agent-owner-unavailable');
    return {
      systemId: this.key.systemId,
      serviceName: this.key.serviceName,
      serviceVersion: agent.serviceVersion,
    };
  }

  get #subscription() {
    const agent = this.#agentRelease;
    if (!agent) throw makeZerospinError('agent-owner-unavailable');
    return { agentName: this.key.agentName, agentVersion: agent.agentVersion };
  }

  get #subscriptionChain() {
    const key = this.#sourceKey;
    const issuer = this.env.ZEROSPIN_AGENT_OWNER;
    if (!issuer) return getServiceVersionChain({ key });
    return Effect.promise(async () => {
      using owner = await issuer.openOwner();
      return await owner.getServiceVersionChain({
        ...key,
        ...this.#subscription,
      });
    });
  }

  readonly #runtime = makeServiceAgentRuntime({
    db: this.db,
    agentRelease: this.#agentRelease,
    installation: getServiceAgentInstallation(this.key, this.#config.system),
    checkInstallation: installation =>
      checkAgentInstallation({
        repoType: 'ServiceAgentRepo',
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
    readPage: cursor =>
      agentOperation(
        Effect.gen({ self: this }, function* () {
          const key = this.#sourceKey;
          const issuer = this.env.ZEROSPIN_AGENT_OWNER;
          const repo = issuer
            ? yield* Effect.promise(async () => {
                using owner = await issuer.openOwner();
                return await owner.getServiceVersionRepo({
                  ...key,
                  ...this.#subscription,
                });
              })
            : yield* getServiceVersionRepo({ key });
          return yield* Effect.promise(() => repo.readPage(cursor)).pipe(
            Effect.flatMap(readRpcEnvelope),
          );
        }),
      ),
    recoveryRegistry: makeRecoveryRegistry(this.repoAlarms),
    inputFailure: (serviceIndex, details) => ({
      ...this.#sourceKey,
      ...this.#subscription,
      serviceIndex,
      ...details,
    }),
    enroll: checkpoint =>
      agentOperation(
        Effect.gen({ self: this }, function* () {
          const chain = yield* this.#subscriptionChain;
          yield* Effect.promise(() =>
            chain.enrollAgentFromImportedCheckpoint({
              ...this.#subscription,
              checkpoint,
            }),
          ).pipe(Effect.flatMap(readRpcEnvelope));
        }),
      ),
    retireSubscription: () =>
      agentOperation(
        Effect.gen({ self: this }, function* () {
          const chain = yield* this.#subscriptionChain;
          yield* Effect.promise(() =>
            chain.retireAgentSubscription(this.#subscription),
          ).pipe(Effect.flatMap(readRpcEnvelope));
        }),
      ),
    activateAgentVersion: agentVersion =>
      agentOperation(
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
      agentOperation(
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
    return agentOperation(
      removedAgentVersion === undefined
        ? this.wakeRegistry.reconcile()
        : Effect.promise(() =>
            this.#config.managedRuntime.runPromise(
              this.#runtime.initialize(false, null, removedAgentVersion),
            ),
          ).pipe(Effect.asVoid),
    );
  }

  preflightStorage() {
    return this.#config.managedRuntime.runPromise(
      preflightRepoStorage({
        ctx: this.ctx,
        db: this.db,
        dbConfig: this.dbConfig,
        migrations: serviceAgentRepoMigratableDORepoConfig.migrations,
        readMaterializedTables: readAgentMaterializedTables,
        isBootstrapped: false,
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async initialize(
    retryFailed = false,
    expectedBinding?: IExpectedAgentInstallation,
    removedAgentVersion?: number,
  ) {
    await this.awaitStartup();
    return this.#config.managedRuntime.runPromise(
      agentOperation(
        this.#runtime.initialize(
          retryFailed,
          expectedBinding,
          removedAgentVersion,
        ),
      ).pipe(makeWorkerRpcEnvelope),
    );
  }

  agentFanoutSubscriber(
    sourceKey: Parameters<typeof getServiceVersionChain>[0]['key'],
    agentVersion: number,
  ): AgentProjectionReceiver<IEvaluatedServiceCommand> {
    if (
      !isEqual(sourceKey, this.#sourceKey) ||
      agentVersion !== this.#agentRelease?.agentVersion
    ) {
      throw makeZerospinError('fanout-source-key-mismatch');
    }
    return new AgentProjectionReceiver(async delivery => {
      await this.awaitStartup();
      return this.#config.managedRuntime.runPromise(
        agentOperation(this.#runtime.receive({ agentVersion, delivery })).pipe(
          makeWorkerRpcEnvelope,
        ),
      );
    });
  }
}
