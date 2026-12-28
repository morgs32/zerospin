import {
  ServiceHistoryCommandSchema,
  type IHistoryRequest,
  type IServiceHistoryCommand,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject } from 'cloudflare:workers';

import { actorCommandArchive } from '../actorCommandHistory/actorCommandArchive.js';
import { actorCommandHistoryDbConfig } from '../actorCommandHistory/actorCommandHistoryDbConfig.js';
import { type IHistoryRow } from '../actorCommandHistory/actorCommandStorage.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import {
  serviceActorCommandChainName,
  type IServiceActorCommandKey,
} from '../ServiceActorCommandChain/serviceActorCommandChainName.js';
import {
  frameworkWorkerRuntime,
  readExecutingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import { serviceActorCommandArchiveName } from './serviceActorCommandArchiveName.js';

export class ServiceActorCommandArchive extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'ServiceActorCommandArchive',
    namespaceBinding: 'SERVICE_ACTOR_COMMAND_ARCHIVE',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...serviceActorCommandArchiveName,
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
      keySchema: serviceActorCommandChainName.keyCodec,
      commandSchema: ServiceHistoryCommandSchema,
    });
  })();

  async append(
    input: IHistoryRow<IServiceHistoryCommand> & {
      sourceKey: IServiceActorCommandKey;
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
      readonly IHistoryRow<IServiceHistoryCommand>[],
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      this.#history.readPage(input).pipe(makeWorkerRpcEnvelope),
    );
  }
}
