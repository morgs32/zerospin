import * as Effect from 'effect/Effect';
import { Server, type Connection } from 'partyserver';

import {
  AggregateSessionChain,
  type IBrowserCommandsRpc,
  type IExecutionBrowserCommandsRpc,
} from '../aggregateSessionChain/AggregateSessionChain.js';
import type { IAggregateSessionConnectionState } from '../aggregateSessionChain/connectionState.js';
import type { IAggregateExecutionReplayProps } from '../aggregateSessionChain/getBrowserCommands/getBrowserCommands.js';
import { reconcileConnectionLocks } from '../aggregateSessionChain/reconcileConnectionLocks.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getLocalAggregateActorVersionRepo } from '../ownerOperations/releaseRepoNamespaces.js';
import type { IActorInitializationStatus } from '../projection/makeActorEnrollment.js';
import {
  observeActorInitialization,
  reportActorInitialization,
} from '../projection/reportActorInitialization.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import {
  authoredReleaseRepoRuntime,
  requireAuthoredWorkerConfig,
} from '../workerConfiguration/workerConfiguration.js';

import { AggregateActorHistory } from './AggregateActorHistory.js';
import { aggregateActorVersionChainMigratableDORepoConfig } from './aggregateActorVersionChainMigratableDORepoConfig.js';

export class AggregateActorVersionChain extends makeMigratableDORepo(
  Server<Cloudflare.Env>,
  {
    repoType: 'AggregateActorVersionChain',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'AGGREGATE_ACTOR_VERSION_CHAIN',
    migratableDORepoConfig: aggregateActorVersionChainMigratableDORepoConfig,
  },
) {
  static options = { hibernate: true };

  // PartyServer persists the connection name before invoking onConnect.
  override async fetch(request: Request) {
    await this.activate();
    return super.fetch(request);
  }

  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);
  readonly #history = new AggregateActorHistory({
    db: this.db,
    key: this.key,
    recoveryRegistry: this.recoveryRegistry,
    managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
    background: promise => this.ctx.waitUntil(promise),
  });

  get archiveFanout() {
    void this.activate();
    return this.#history.archiveFanout;
  }
  readonly #session = new AggregateSessionChain({
    actorHistory: this.#history,
    db: this.db,
    key: this.key,
    system: requireAuthoredWorkerConfig().system,
    getConnections: <T>() => this.getConnections<T>(),
    getConnection: <T>(id: string) => this.getConnection<T>(id),
  });

  async initializeCheckpoint(
    checkpoint: Parameters<AggregateActorHistory['initializeCheckpoint']>[0],
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(this.#history.initializeCheckpoint(checkpoint)),
    );
  }

  async notifyReady() {
    await this.activate();
    return this.#notifyWaitingSockets({ status: 'ready' });
  }

  async notifyInitializationFailed(props: { code: string }) {
    await this.activate();
    return this.#notifyWaitingSockets({ status: 'failed', code: props.code });
  }

  #reportInitialization(
    connection: Connection<IAggregateSessionConnectionState>,
    status: IActorInitializationStatus,
  ) {
    reportActorInitialization(connection, status, state =>
      connection.setState({ ...state, phase: 'awaiting-resume' }),
    );
  }

  #notifyWaitingSockets(status: IActorInitializationStatus) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.sync(() => {
          for (const connection of this.getConnections<IAggregateSessionConnectionState>()) {
            this.#reportInitialization(connection, status);
          }
        }),
      ),
    );
  }

  override onRepoStartup() {
    return Effect.gen({ self: this }, function* () {
      yield* reconcileConnectionLocks(this.db, <T>() =>
        this.getConnections<T>(),
      );
    });
  }

  async getResolvedThrough(
    ...args: Parameters<AggregateSessionChain['getResolvedThrough']>
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#session
        .getResolvedThrough(...args)
        .pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  getBrowserCommands(
    props: Omit<IAggregateExecutionReplayProps, 'db' | 'key' | 'history'>,
  ): Promise<IExecutionBrowserCommandsRpc>;

  getBrowserCommands(
    ...args: Parameters<AggregateSessionChain['getBrowserCommands']>
  ): Promise<IBrowserCommandsRpc>;

  async getBrowserCommands(
    ...args: Parameters<AggregateSessionChain['getBrowserCommands']>
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#session
        .getBrowserCommands(...args)
        .pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  override async onConnect(
    ...[connection, context]: Parameters<AggregateSessionChain['onConnect']>
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      runWorkerInvocation(
        this.#session.onConnect(connection, context).pipe(
          Effect.andThen(
            observeActorInitialization({
              connection,
              ctx: this.ctx,
              getRepo: identity =>
                getLocalAggregateActorVersionRepo({
                  key: { ...this.key, identity },
                }),
              report: status => this.#reportInitialization(connection, status),
            }),
          ),
        ),
      ),
    );
  }

  override async onClose(
    ...args: Parameters<AggregateSessionChain['onClose']>
  ): Promise<void> {
    await this.activate();
    return this.#session.onClose(...args);
  }

  override async onError(
    ...args: Parameters<AggregateSessionChain['onError']>
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#session.onError(...args),
    );
  }

  override async onMessage(
    ...args: Parameters<AggregateSessionChain['onMessage']>
  ): Promise<void> {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      runWorkerInvocation(this.#session.onMessage(...args)),
    );
  }

  async appendExposedCommands(
    props: Parameters<AggregateSessionChain['appendExposedCommands']>[0],
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#session
        .appendExposedCommands(props)
        .pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async getCheckpoint(
    props: Parameters<AggregateSessionChain['getCheckpoint']>[0],
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#session
        .getCheckpoint(props)
        .pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }
}
