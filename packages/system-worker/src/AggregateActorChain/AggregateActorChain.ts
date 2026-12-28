import {
  type IAggregateHistoryCommand,
  type IAggregateHistoryEntry,
  type IHistoryRequest,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { Server } from 'partyserver';

import { actorChainDbConfig } from '../actorVersionHistory/actorChainDbConfig.js';
import { notifyActorEnrollment } from '../actorVersionHistory/notifyActorEnrollment.js';
import { getAggregateActorCommandArchive } from '../AggregateActorCommandArchive/getAggregateActorCommandArchive.js';
import {
  AggregateActorVersionKeySchema,
  type IAggregateActorVersionKey,
} from '../AggregateActorVersionArchive/aggregateActorArchive.js';
import { getAggregateActorExposedArchive } from '../AggregateActorVersionArchive/getAggregateActorExposedArchive.js';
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
import { AggregateActorStorage } from './AggregateActorStorage.js';

export class AggregateActorChain extends makeMigratableDORepo(
  Server<Cloudflare.Env>,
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
  static options = { hibernate: true };

  readonly #history = new AggregateActorStorage({
    db: this.db,
    commitWithRecovery: this.repoAlarms.commitWithRecovery,
    activate: this.activate,
    key: this.key,
    getCommandArchive: getAggregateActorCommandArchive,
    getVersionArchive: getAggregateActorExposedArchive,
  });

  async notifyReady(input: { sourceKey: IAggregateActorVersionKey }) {
    return this.#notify(input.sourceKey, { status: 'ready' });
  }

  async notifyInitializationFailed(input: {
    sourceKey: IAggregateActorVersionKey;
    code: string;
  }) {
    return this.#notify(input.sourceKey, {
      status: 'failed',
      code: input.code,
    });
  }

  #notify(
    sourceKey: IAggregateActorVersionKey,
    status: { status: 'ready' } | { status: 'failed'; code: string },
  ) {
    return runWorkerPromise(
      notifyActorEnrollment({
        key: this.key,
        sourceKey,
        status,
        sourceSchema: AggregateActorVersionKeySchema,
        activate: this.activate,
        split: ({ aggregateVersion, actorVersion, ...key }) => ({
          key,
          ownerVersion: aggregateVersion,
          actorVersion,
        }),
        connections: () => this.getConnections(),
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async appendOriginalCommand(input: {
    sourceKey: IAggregateActorKey;
    command: IAggregateHistoryCommand;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      this.#history.appendOriginalCommand(input).pipe(makeWorkerRpcEnvelope),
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

  async initializeCheckpoint(
    input: Parameters<AggregateActorStorage['initializeCheckpoint']>[0],
  ) {
    return runWorkerPromise(
      this.#history.initializeCheckpoint(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async appendExposedCommands(
    input: Parameters<AggregateActorStorage['appendExposedCommands']>[0],
  ) {
    return runWorkerPromise(
      this.#history.appendExposedCommands(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async getCheckpoint(
    input: Parameters<AggregateActorStorage['getCheckpoint']>[0],
  ) {
    return runWorkerPromise(
      this.#history.getCheckpoint(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async getResolvedThrough(
    input: Parameters<AggregateActorStorage['getResolvedThrough']>[0],
  ) {
    return runWorkerPromise(
      this.#history.getResolvedThrough(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async readExposedCommands(
    input: Parameters<AggregateActorStorage['readExposedCommands']>[0],
  ) {
    return runWorkerPromise(
      this.#history.readExposedCommands(input).pipe(makeWorkerRpcEnvelope),
    );
  }
}
