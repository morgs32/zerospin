import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';
import {
  Server,
  type Connection,
  type ConnectionContext,
  type WSMessage,
} from 'partyserver';

import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getLocalServiceActorVersionRepo } from '../ownerOperations/releaseRepoNamespaces.js';
import type { IActorInitializationStatus } from '../projection/makeActorEnrollment.js';
import {
  observeActorInitialization,
  reportActorInitialization,
} from '../projection/reportActorInitialization.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { broadcastServiceCommands } from '../serviceProjection/broadcastServiceCommands.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import { authoredReleaseRepoRuntime } from '../workerConfiguration/workerConfiguration.js';

import { type appendExposedCommands } from './appendExposedCommands.js';
import { accessClose } from './authorizeSocket.js';
import type { IServiceConnectionState } from './connectionState.js';
import { disposeConnection } from './disposeConnection.js';
import { onConnect } from './onConnect/onConnect.js';
import { onMessage } from './onMessage/onMessage.js';
import { reconcileConnectionLocks } from './reconcileConnectionLocks.js';
import { ServiceActorHistory } from './ServiceActorHistory.js';
import type { IServiceOutcomeOwner } from './serviceActorOutcomeOwner.js';
import { serviceActorVersionChainMigratableDORepoConfig } from './serviceActorVersionChainMigratableDORepoConfig.js';

export class ServiceActorVersionChain extends makeMigratableDORepo(
  Server<Cloudflare.Env>,
  {
    repoType: 'ServiceActorVersionChain',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'SERVICE_ACTOR_VERSION_CHAIN',
    migratableDORepoConfig: serviceActorVersionChainMigratableDORepoConfig,
  },
) {
  static options = { hibernate: true };

  // PartyServer persists the connection name before invoking onConnect.
  override async fetch(request: Request) {
    await this.activate();
    return super.fetch(request);
  }

  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);
  readonly #history = new ServiceActorHistory({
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

  async initializeCheckpoint(
    checkpoint: Parameters<ServiceActorHistory['initializeCheckpoint']>[0],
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
    connection: Connection<IServiceConnectionState>,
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
          for (const connection of this.getConnections<IServiceConnectionState>()) {
            this.#reportInitialization(connection, status);
          }
        }),
      ),
    );
  }

  override onRepoStartup() {
    return reconcileConnectionLocks(this.db, <T>() => this.getConnections<T>());
  }

  // Asynchronous policy reads must not let a later append overtake this one on live sockets.
  readonly #publication = Semaphore.makeUnsafe(1);

  /** Commit complete selected history before acknowledgement; sockets follow that durable append. */
  async appendExposedCommands(
    props: Omit<Parameters<typeof appendExposedCommands>[1], 'key'>,
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#history.append(props).pipe(
        Effect.tap(broadcasts =>
          broadcastServiceCommands({
            db: this.db,
            key: this.key,
            broadcasts,
            connections: () => this.getConnections<IServiceConnectionState>(),
          }),
        ),
        Effect.asVoid,
        this.#publication.withPermits(1),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  async getCheckpoint(props: { serviceIndex?: number } = {}) {
    await this.activate();
    const { serviceIndex } = props;

    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#history
        .getCheckpoint(serviceIndex)
        .pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Prove private progress through the captured Service position without decoding public commands. */
  async getResolvedThrough(props: {
    owner: IServiceOutcomeOwner;
    afterOutcomeIndex: number;
    throughServiceIndex: number;
  }) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#history
        .getResolvedThrough(props)
        .pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /* Return the captured Service head even when the bounded page ends earlier. */
  async getBrowserCommands(props: {
    afterServiceIndex: number;
    models: Readonly<Record<string, unknown>>;
  }) {
    await this.activate();
    const { afterServiceIndex, models } = props;

    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const checkpoint = this.#history.readHead();
        const commands = yield* this.#history.readBrowserPage({
          afterServiceIndex,
          models,
          throughServiceIndex: checkpoint.serviceIndex,
        });
        return { ...checkpoint, commands };
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  override async onClose(connection: Connection<IServiceConnectionState>) {
    await this.activate();
    disposeConnection({ db: this.db, connection });
  }

  override async onError(
    connection: Connection<IServiceConnectionState>,
    error: unknown,
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.logError('Service connection failed', error).pipe(
        Effect.ensuring(
          Effect.sync(() =>
            disposeConnection({
              db: this.db,
              connection,
              code: 1011,
              reason: 'service-session-connection-error',
            }),
          ),
        ),
      ),
    );
  }

  /** Validate the trusted admission and install its selected connection capabilities. */
  override async onConnect(
    connection: Connection<IServiceConnectionState>,
    context: ConnectionContext,
  ): Promise<void> {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      runWorkerInvocation(
        onConnect({
          connection,
          request: context.request,
          key: this.key,
          db: this.db,
        }).pipe(
          Effect.andThen(
            observeActorInitialization({
              connection,
              ctx: this.ctx,
              getRepo: identity =>
                getLocalServiceActorVersionRepo({
                  key: { ...this.key, identity },
                }),
              report: status => this.#reportInitialization(connection, status),
            }),
          ),
          Effect.catchCause(cause =>
            Effect.sync(() => {
              const reason = cause.reasons[0];
              const close =
                reason?._tag === 'Fail' ? accessClose(reason.error) : undefined;
              disposeConnection({
                db: this.db,
                connection,
                ...(close ?? {
                  code: 4004,
                  reason: 'service-session-admission-invalid',
                }),
              });
            }),
          ),
        ),
      ),
    );
  }

  /** Replay retained Service actor commands before live delivery; dispose failed synchronization. */
  override async onMessage(
    connection: Connection<IServiceConnectionState>,
    message: WSMessage,
  ): Promise<void> {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      runWorkerInvocation(
        onMessage({
          connection,
          message,
          db: this.db,
          key: this.key,
          history: this.#history,
        }).pipe(
          Effect.catchCause(cause =>
            Effect.logError(
              'Service socket synchronization failed',
              cause,
            ).pipe(
              Effect.ensuring(
                Effect.sync(() =>
                  disposeConnection({
                    db: this.db,
                    connection,
                    code: 4003,
                    reason: 'state-required',
                    message: {
                      type: 'state-required',
                      reason: 'server-failure',
                    },
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
