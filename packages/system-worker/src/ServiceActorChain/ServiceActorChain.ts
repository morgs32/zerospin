import {
  type IHistoryRequest,
  type IServiceHistoryCommand,
  type IServiceHistoryEntry,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import {
  Server,
  type Connection,
  type ConnectionContext,
  type WSMessage,
} from 'partyserver';

import type { IState } from '../actorSocket/types.js';
import { actorChainDbConfig } from '../actorVersionHistory/actorChainDbConfig.js';
import { notifyActorEnrollment } from '../actorVersionHistory/notifyActorEnrollment.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { getServiceActorCommandArchive } from '../ServiceActorCommandArchive/getServiceActorCommandArchive.js';
import { getServiceActorExposedArchive } from '../ServiceActorExposedArchive/getServiceActorExposedArchive.js';
import {
  ServiceActorVersionKeySchema,
  type IServiceActorVersionKey,
} from '../ServiceActorExposedArchive/serviceActorArchive.js';
import {
  frameworkWorkerRuntime,
  readExecutingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import {
  serviceActorChainName,
  type IServiceActorKey,
} from './serviceActorChainName.js';
import { serviceActorSocket } from './serviceActorSocket.js';
import { ServiceActorStorage } from './ServiceActorStorage.js';

export class ServiceActorChain extends makeMigratableDORepo(
  Server<Cloudflare.Env>,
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
  static options = { hibernate: true };

  readonly #history = new ServiceActorStorage({
    db: this.db,
    commitWithRecovery: this.repoAlarms.commitWithRecovery,
    activate: this.activate,
    key: this.key,
    getCommandArchive: getServiceActorCommandArchive,
    getVersionArchive: getServiceActorExposedArchive,
  });

  readonly #socket = serviceActorSocket(this.key, {
    db: this.db,
    history: this.#history,
    alarms: this.repoAlarms,
    recovery: makeRecoveryRegistry(this.repoAlarms),
    getConnection: this.getConnection.bind(this),
    getConnections: this.getConnections.bind(this),
  });

  override async fetch(request: Request) {
    await this.activate();
    return super.fetch(request);
  }

  override async onConnect(
    connection: Connection<IState>,
    context: ConnectionContext,
  ) {
    await this.activate();
    return runWorkerPromise(
      runWorkerInvocation(this.#socket.connect(connection, context.request)),
    );
  }

  override async onMessage(connection: Connection<IState>, message: WSMessage) {
    await this.activate();
    return runWorkerPromise(
      runWorkerInvocation(this.#socket.message(connection, message)),
    );
  }

  override async onClose(connection: Connection<IState>) {
    await this.activate();
    this.#socket.close(connection);
  }

  override async onError(connection: Connection<IState>) {
    await this.activate();
    this.#socket.close(connection, 1011, 'service-session-connection-error');
  }

  async notifyReady(input: { sourceKey: IServiceActorVersionKey }) {
    return this.#notify(input.sourceKey, { status: 'ready' });
  }

  async notifyInitializationFailed(input: {
    sourceKey: IServiceActorVersionKey;
    code: string;
  }) {
    return this.#notify(input.sourceKey, {
      status: 'failed',
      code: input.code,
    });
  }

  #notify(
    sourceKey: IServiceActorVersionKey,
    status: { status: 'ready' } | { status: 'failed'; code: string },
  ) {
    return runWorkerPromise(
      notifyActorEnrollment({
        key: this.key,
        sourceKey,
        status,
        sourceSchema: ServiceActorVersionKeySchema,
        activate: this.activate,
        split: ({ serviceVersion, actorVersion, ...key }) => ({
          key,
          ownerVersion: serviceVersion,
          actorVersion,
        }),
        connections: () => this.getConnections(),
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async appendOriginalCommand(input: {
    sourceKey: IServiceActorKey;
    command: IServiceHistoryCommand;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      this.#history.appendOriginalCommand(input).pipe(
        Effect.tap(() => Effect.sync(this.#socket.wake)),
        makeWorkerRpcEnvelope,
      ),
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

  async initializeCheckpoint(
    input: Parameters<ServiceActorStorage['initializeCheckpoint']>[0],
  ) {
    return runWorkerPromise(
      this.#history.initializeCheckpoint(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async appendExposedCommands(
    input: Parameters<ServiceActorStorage['appendExposedCommands']>[0],
  ) {
    return runWorkerPromise(
      this.#history.appendExposedCommands(input).pipe(
        Effect.tap(() => Effect.sync(this.#socket.wake)),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  async getCheckpoint(
    input: Parameters<ServiceActorStorage['getCheckpoint']>[0],
  ) {
    return runWorkerPromise(
      this.#history.getCheckpoint(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async getResolvedThrough(
    input: Parameters<ServiceActorStorage['getResolvedThrough']>[0],
  ) {
    return runWorkerPromise(
      this.#history.getResolvedThrough(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async readBrowserPage(
    input: Parameters<ServiceActorStorage['readBrowserPage']>[0],
  ): Promise<
    IRpcEnvelope<
      Effect.Success<ReturnType<ServiceActorStorage['readBrowserPage']>>,
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      this.#history.readBrowserPage(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  async readExposedCommands(
    input: Parameters<ServiceActorStorage['readExposedCommands']>[0],
  ) {
    return runWorkerPromise(
      this.#history.readExposedCommands(input).pipe(makeWorkerRpcEnvelope),
    );
  }
}
