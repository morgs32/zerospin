import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { initializeAgentCheckpoint } from '../agentNodeFanout/initializeAgentCheckpoint.js';
import { makeAgentNodeFanout } from '../agentNodeFanout/makeAgentNodeFanout.js';
import { getAggregateAgentNodeRepo } from '../AggregateAgentNodeRepo/getAggregateAgentNodeRepo.js';
import { genesisDispositionChainHash } from '../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import type { IAggregateProjectionKey } from '../aggregateProjection/resolveAggregateProjectionView.js';
import type {
  IAggregateAgentExposedPublication,
  IAggregateExposedPublication,
} from '../aggregateSessionChain/aggregateExposedPublication.js';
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
import {
  readAggregateAgentPage,
  readAggregateAgentTip,
} from './readAggregateAgentPage.js';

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
  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);
  readonly #nodeFanout = makeAgentNodeFanout({
    RpcTarget,
    managedRuntime: this.#config.managedRuntime,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    db: this.db,
    key: this.key,
    recoveryRegistry: this.recoveryRegistry,
    enabled: () => {
      const agent =
        this.#config.system.aggregates[this.key.aggregateName]?.agents?.[
          this.key.agentName
        ];
      return (
        agent?.aggregateVersion === this.key.aggregateVersion &&
        agent.agentVersion === this.key.agentVersion
      );
    },
    readTip: () => readAggregateAgentTip(this.db),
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
        ).pipe(this.repoAlarms.commitWithRecovery),
      ),
    );
  }

  get nodeFanout() {
    return this.#nodeFanout;
  }

  appendExposedCommands(props: {
    sourceKey: IAggregateProjectionKey;
    commands: readonly (
      | IAggregateAgentExposedPublication
      | IAggregateExposedPublication
    )[];
  }) {
    return this.#config.managedRuntime.runPromise(
      appendExposedCommands(this.db, { ...props, key: this.key }).pipe(
        this.repoAlarms.commitWithRecovery,
        makeWorkerRpcEnvelope,
      ),
    );
  }

  getCheckpoint(props: { aggregateIndex: number }) {
    return this.#config.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(getCheckpoint({ db: this.db, ...props })),
    );
  }
}
