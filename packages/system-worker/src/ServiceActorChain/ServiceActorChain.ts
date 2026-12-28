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
import { actorChainDbConfig } from '../actorVersionHistory/actorChainDbConfig.js';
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
  serviceActorChainName,
  type IServiceActorKey,
} from './serviceActorChainName.js';

export class ServiceActorChain extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'ServiceActorChain',
    namespaceBinding: 'SERVICE_ACTOR_CHAIN',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...serviceActorChainName,
      dbConfig: actorChainDbConfig,
    }),
  },
) {
  readonly #history = actorCommandHistory({
    db: this.db,
    commitWithRecovery: this.repoAlarms.commitWithRecovery,
    activate: this.activate,
    key: this.key,
    keySchema: serviceActorChainName.keyCodec,
    commandSchema: ServiceHistoryCommandSchema,
    sourceIndex: command => command.serviceIndex,
    getArchive: getServiceActorCommandArchive,
  });

  async appendOriginalCommand(input: {
    sourceKey: IServiceActorKey;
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
