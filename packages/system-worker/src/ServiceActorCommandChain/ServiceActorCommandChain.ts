import {
  ServiceHistoryCommandSchema,
  type IHistoryRequest,
  type IServiceHistoryCommand,
  type IServiceHistoryEntry,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject } from 'cloudflare:workers';

import { actorCommandHistory } from '../actorCommandHistory/actorCommandHistory.js';
import { actorCommandHistoryDbConfig } from '../actorCommandHistory/actorCommandHistoryDbConfig.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { getServiceActorCommandArchive } from '../ServiceActorCommandArchive/getServiceActorCommandArchive.js';
import {
  frameworkWorkerRuntime,
  readExecutingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import {
  serviceActorCommandChainName,
  type IServiceActorCommandKey,
} from './serviceActorCommandChainName.js';

export class ServiceActorCommandChain extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'ServiceActorCommandChain',
    namespaceBinding: 'SERVICE_ACTOR_COMMAND_CHAIN',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...serviceActorCommandChainName,
      dbConfig: actorCommandHistoryDbConfig,
    }),
  },
) {
  readonly #history = actorCommandHistory({
    db: this.db,
    commitWithRecovery: this.repoAlarms.commitWithRecovery,
    activate: this.activate,
    key: this.key,
    keySchema: serviceActorCommandChainName.keyCodec,
    commandSchema: ServiceHistoryCommandSchema,
    sourceIndex: command => command.serviceIndex,
    getArchive: getServiceActorCommandArchive,
  });

  async append(input: {
    sourceKey: IServiceActorCommandKey;
    command: IServiceHistoryCommand;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      this.#history.append(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async readPage(
    input: IHistoryRequest,
  ): Promise<
    IRpcEnvelope<
      { commands: readonly IServiceHistoryEntry[]; hasOlder: boolean },
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      this.#history.readPage(input).pipe(makeWorkerRpcEnvelope),
    );
  }
}
