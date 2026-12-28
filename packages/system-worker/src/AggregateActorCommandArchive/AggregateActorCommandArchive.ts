import {
  AggregateHistoryCommandSchema,
  type IAggregateHistoryCommand,
  type IHistoryRequest,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject } from 'cloudflare:workers';

import { actorCommandArchive } from '../actorCommandHistory/actorCommandArchive.js';
import { actorCommandHistoryDbConfig } from '../actorCommandHistory/actorCommandHistoryDbConfig.js';
import { type IHistoryRow } from '../actorCommandHistory/actorCommandStorage.js';
import {
  aggregateActorCommandChainName,
  type IAggregateActorCommandKey,
} from '../AggregateActorCommandChain/aggregateActorCommandChainName.js';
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

import { aggregateActorCommandArchiveName } from './aggregateActorCommandArchiveName.js';

export class AggregateActorCommandArchive extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'AggregateActorCommandArchive',
    namespaceBinding: 'AGGREGATE_ACTOR_COMMAND_ARCHIVE',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...aggregateActorCommandArchiveName,
      dbConfig: actorCommandHistoryDbConfig,
    }),
  },
) {
  readonly #history = (() => {
    const { firstActorCommandIndex, ...key } = this.key;
    return actorCommandArchive({
      db: this.db,
      activate: this.activate,
      key,
      firstActorCommandIndex,
      keySchema: aggregateActorCommandChainName.keyCodec,
      commandSchema: AggregateHistoryCommandSchema,
    });
  })();

  async append(
    input: IHistoryRow<IAggregateHistoryCommand> & {
      sourceKey: IAggregateActorCommandKey;
    },
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      this.#history.append(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async readPage(
    input: IHistoryRequest,
  ): Promise<
    IRpcEnvelope<
      readonly IHistoryRow<IAggregateHistoryCommand>[],
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      this.#history.readPage(input).pipe(makeWorkerRpcEnvelope),
    );
  }
}
