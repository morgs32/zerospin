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
import { actorChainDbConfig } from '../actorVersionHistory/actorChainDbConfig.js';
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
  aggregateActorChainName,
  type IAggregateActorKey,
} from './aggregateActorChainName.js';

export class AggregateActorChain extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'AggregateActorChain',
    namespaceBinding: 'AGGREGATE_ACTOR_CHAIN',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...aggregateActorChainName,
      dbConfig: actorChainDbConfig,
    }),
  },
) {
  readonly #history = actorCommandHistory({
    db: this.db,
    commitWithRecovery: this.repoAlarms.commitWithRecovery,
    activate: this.activate,
    key: this.key,
    keySchema: aggregateActorChainName.keyCodec,
    commandSchema: AggregateHistoryCommandSchema,
    sourceIndex: command => command.aggregateIndex,
    getArchive: getAggregateActorCommandArchive,
  });

  async appendOriginalCommand(input: {
    sourceKey: IAggregateActorKey;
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
