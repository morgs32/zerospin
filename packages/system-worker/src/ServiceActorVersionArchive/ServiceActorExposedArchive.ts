import { DurableObject } from 'cloudflare:workers';

import { actorVersionArchiveDbConfig } from '../actorVersionHistory/actorVersionArchive.js';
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
  serviceActorArchive,
  serviceActorArchiveName,
  type IServiceActorVersionArchive,
} from './serviceActorArchive.js';

export class ServiceActorExposedArchive
  extends makeMigratableDORepo(DurableObject<Cloudflare.Env>, {
    repoType: 'ServiceActorExposedArchive',
    namespaceBinding: 'SERVICE_ACTOR_EXPOSED_ARCHIVE',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...serviceActorArchiveName,
      dbConfig: actorVersionArchiveDbConfig,
    }),
  })
  implements IServiceActorVersionArchive
{
  readonly #archive = serviceActorArchive({
    db: this.db,
    activate: this.activate,
    key: this.key,
  });

  async appendExposedCommands(
    input: Parameters<IServiceActorVersionArchive['appendExposedCommands']>[0],
  ) {
    return runWorkerPromise(
      this.#archive.appendExposedCommands(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async getPage(input: Parameters<IServiceActorVersionArchive['getPage']>[0]) {
    return runWorkerPromise(
      this.#archive.getPage(input).pipe(makeWorkerRpcEnvelope),
    );
  }
}
