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
  aggregateActorArchive,
  aggregateActorArchiveName,
  type IAggregateActorVersionArchive,
} from './aggregateActorArchive.js';

export class AggregateActorExposedArchive
  extends makeMigratableDORepo(DurableObject<Cloudflare.Env>, {
    repoType: 'AggregateActorExposedArchive',
    namespaceBinding: 'AGGREGATE_ACTOR_EXPOSED_ARCHIVE',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...aggregateActorArchiveName,
      dbConfig: actorVersionArchiveDbConfig,
    }),
  })
  implements IAggregateActorVersionArchive
{
  readonly #archive = aggregateActorArchive({
    db: this.db,
    activate: this.activate,
    key: this.key,
  });

  async appendExposedCommands(
    input: Parameters<
      IAggregateActorVersionArchive['appendExposedCommands']
    >[0],
  ) {
    return runWorkerPromise(
      this.#archive.appendExposedCommands(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async getPage(
    input: Parameters<IAggregateActorVersionArchive['getPage']>[0],
  ) {
    return runWorkerPromise(
      this.#archive.getPage(input).pipe(makeWorkerRpcEnvelope),
    );
  }
}
