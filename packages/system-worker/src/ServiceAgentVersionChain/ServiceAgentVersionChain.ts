import { getSelectedAgentRelease } from '@zerospin/core/agent/getAgentRelease';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { initializeAgentCheckpoint } from '../agentNodeFanout/initializeAgentCheckpoint.js';
import { makeAgentNodeFanout } from '../agentNodeFanout/makeAgentNodeFanout.js';
import {
  agentWorkerConfig,
  requireAgentWorkerConfig,
} from '../makeDORepo/makeDORepo.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { IResourceBranchCheckpoint } from '../resourceBranch/resourceBranch.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { getServiceAgentNodeRepo } from '../ServiceAgentNodeRepo/getServiceAgentNodeRepo.js';
import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';

import { appendExposedCommands } from './appendExposedCommands.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';

import {
  readServiceAgentCommandPage,
  readServiceHistoryCheckpoint,
} from './readServiceAgentHistory.js';
import { serviceAgentVersionChainMigratableDORepoConfig } from './serviceAgentVersionChainMigratableDORepoConfig.js';

/** Retain public Service Agent history independently of materialized resources. */
export class ServiceAgentVersionChain extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'ServiceAgentVersionChain',
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'SERVICE_AGENT_VERSION_CHAIN',
    migratableDORepoConfig: serviceAgentVersionChainMigratableDORepoConfig,
  },
) {
  get #config() {
    return requireAgentWorkerConfig(this[agentWorkerConfig]);
  }

  readonly recoveryRegistry = makeRecoveryRegistry<unknown>({
    storage: this.ctx.storage,
  });
  readonly #nodeFanout = makeAgentNodeFanout({
    RpcTarget,
    managedRuntime: this.#config.managedRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    background: promise => this.ctx.waitUntil(promise),
    db: this.db,
    key: this.key,
    recoveryRegistry: this.recoveryRegistry,
    enabled: () => {
      const registry =
        this.#config.system.serviceAgents[this.key.serviceName]?.[
          this.key.agentName
        ];
      const agent = getSelectedAgentRelease(registry);
      return (
        agent?.serviceVersion === this.key.serviceVersion &&
        agent.agentVersion === this.key.agentVersion
      );
    },
    readPage: page =>
      Effect.sync(() => {
        const checkpoint = readServiceHistoryCheckpoint(this.db);
        const rows = readServiceAgentCommandPage({
          db: this.db,
          afterServiceIndex: page.afterIndex,
          throughServiceIndex: Math.min(
            page.maxIndex ?? checkpoint.serviceIndex,
            checkpoint.serviceIndex,
          ),
        });
        return {
          rows: rows.map(row => ({ row, index: row.serviceIndex })),
          lastIndex: checkpoint.serviceIndex,
        };
      }),
    deliver: delivery =>
      Effect.gen({ self: this }, function* () {
        const repo = yield* getServiceAgentNodeRepo({
          key: {
            systemId: this.key.systemId,
            serviceName: this.key.serviceName,
            agentName: this.key.agentName,
          },
        });
        yield* Effect.acquireUseRelease(
          Effect.promise(() => repo.nodeFanoutSubscriber(this.key)),
          receiver =>
            Effect.promise(() => receiver.receive(delivery)).pipe(
              Effect.flatMap(readRpcEnvelope),
            ),
          receiver => Effect.sync(() => receiver[Symbol.dispose]()),
        );
      }),
  });

  initializeCheckpoint(checkpoint: IResourceBranchCheckpoint) {
    return this.#config.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        initializeAgentCheckpoint(
          this.db,
          checkpoint,
          genesisDispositionChainHash(),
        ),
      ),
    );
  }

  get nodeFanout() {
    return this.#nodeFanout;
  }

  override onRepoStartup() {
    return this.#nodeFanout.wake();
  }

  override onAlarm(): Promise<void> {
    return this.#config.managedRuntime.runPromise(
      runWorkerInvocation(this.recoveryRegistry.run()),
    );
  }

  appendExposedCommands(
    props: Omit<Parameters<typeof appendExposedCommands>[1], 'key'>,
  ) {
    return this.#config.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        yield* this.#nodeFanout.producerLease;
        return yield* appendExposedCommands(this.db, {
          ...props,
          key: this.key,
        });
      }).pipe(
        Effect.asVoid,
        Effect.ensuring(this.#nodeFanout.wake().pipe(Effect.exit)),
        Effect.scoped,
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  getCheckpoint(props: { serviceIndex?: number } = {}) {
    const { serviceIndex } = props;

    return this.#config.managedRuntime.runPromise(
      Effect.sync(() =>
        readServiceHistoryCheckpoint(this.db, serviceIndex),
      ).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }
}
