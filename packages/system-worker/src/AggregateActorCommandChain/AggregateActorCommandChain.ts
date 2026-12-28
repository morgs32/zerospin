import {
  AggregateHistoryCommandSchema,
  type IAggregateHistoryCommand,
  type IAggregateHistoryEntry,
  type IHistoryRequest,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject } from 'cloudflare:workers';

import { actorCommandHistory } from '../actorCommandHistory/actorCommandHistory.js';
import { actorCommandHistoryDbConfig } from '../actorCommandHistory/actorCommandHistoryDbConfig.js';
import { getAggregateActorCommandArchive } from '../AggregateActorCommandArchive/getAggregateActorCommandArchive.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import {
  frameworkWorkerRuntime,
  readExecutingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import {
  aggregateActorCommandChainName,
  type IAggregateActorCommandKey,
} from './aggregateActorCommandChainName.js';

export class AggregateActorCommandChain extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'AggregateActorCommandChain',
    namespaceBinding: 'AGGREGATE_ACTOR_COMMAND_CHAIN',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...aggregateActorCommandChainName,
      dbConfig: actorCommandHistoryDbConfig,
    }),
  },
) {
  readonly #history = actorCommandHistory({
    db: this.db,
    commitWithRecovery: this.repoAlarms.commitWithRecovery,
    activate: this.activate,
    key: this.key,
    keySchema: aggregateActorCommandChainName.keyCodec,
    commandSchema: AggregateHistoryCommandSchema,
    sourceIndex: command => command.aggregateIndex,
    getArchive: getAggregateActorCommandArchive,
  });

  async append(input: {
    sourceKey: IAggregateActorCommandKey;
    command: IAggregateHistoryCommand;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      this.#history.append(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async readPage(
    input: IHistoryRequest,
  ): Promise<
    IRpcEnvelope<
      { commands: readonly IAggregateHistoryEntry[]; hasOlder: boolean },
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      this.#history.readPage(input).pipe(makeWorkerRpcEnvelope),
    );
  }
}
