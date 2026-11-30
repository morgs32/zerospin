import { getSelectedAgentRelease } from '@zerospin/core/agent/getAgentRelease';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { initializeAgentCheckpoint } from '../agentNodeFanout/initializeAgentCheckpoint.js';
import { makeAgentNodeFanout } from '../agentNodeFanout/makeAgentNodeFanout.js';
import { getAggregateAgentNodeRepo } from '../AggregateAgentNodeRepo/getAggregateAgentNodeRepo.js';
import { genesisDispositionChainHash } from '../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import type { IAggregateProjectionKey } from '../aggregateProjection/resolveAggregateProjectionView.js';
import type { IAggregateAgentExposedPublication } from '../aggregateSessionChain/aggregateExposedPublication.js';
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

import { aggregateAgentVersionChainMigratableDORepoConfig } from './aggregateAgentVersionChainMigratableDORepoConfig.js';
import { appendExposedCommands } from './appendExposedCommands.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';

import { getCheckpoint } from './getCheckpoint.js';
import { readAggregateAgentPage } from './readAggregateAgentPage.js';

export class AggregateAgentVersionChain extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'AggregateAgentVersionChain',
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'AGGREGATE_AGENT_VERSION_CHAIN',
    migratableDORepoConfig: aggregateAgentVersionChainMigratableDORepoConfig,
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
        this.#config.system.aggregateAgents[this.key.aggregateName]?.[
          this.key.agentName
        ];
      const agent = getSelectedAgentRelease(registry);
      return (
        agent?.aggregateVersion === this.key.aggregateVersion &&
        agent.agentVersion === this.key.agentVersion
      );
    },
    readPage: page => readAggregateAgentPage(this.db, page),
    deliver: delivery =>
      Effect.gen({ self: this }, function* () {
        const repo = yield* getAggregateAgentNodeRepo({
          key: {
            systemId: this.key.systemId,
            aggregateName: this.key.aggregateName,
            aggregateId: this.key.aggregateId,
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

  appendExposedCommands(props: {
    sourceKey: IAggregateProjectionKey;
    commands: readonly IAggregateAgentExposedPublication[];
  }) {
    return this.#config.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        yield* this.#nodeFanout.producerLease;
        yield* appendExposedCommands(this.db, { ...props, key: this.key });
      }).pipe(
        Effect.ensuring(this.#nodeFanout.wake().pipe(Effect.exit)),
        Effect.scoped,
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  getCheckpoint(props: { aggregateIndex: number }) {
    return this.#config.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(getCheckpoint({ db: this.db, ...props })),
    );
  }
}
