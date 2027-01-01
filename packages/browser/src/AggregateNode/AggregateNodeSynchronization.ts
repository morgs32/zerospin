import type { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { hasAggregateNodeCheckpoint } from '@zerospin/core/AggregateNode/hasAggregateNodeCheckpoint';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { isActorSocketAccessReason } from '@zerospin/core/Node/ActorSocketReadinessSchema';
import {
  isZerospinError,
  makeZerospinError,
  type IFrameworkError,
} from '@zerospin/error';
import type { makeTelemetryLayer } from '@zerospin/logger';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Tracer from 'effect/Tracer';

import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { isAdmissionUncertain } from '../Node/isAdmissionUncertain.ts';
import { isBrowserOffline } from '../Node/isBrowserOffline.ts';
import { isNodeAdmissionBackpressure } from '../Node/isNodeAdmissionBackpressure.ts';
import { isNodeAdmissionRejected } from '../Node/isNodeAdmissionRejected.ts';
import { isRenewalUnavailable } from '../Node/isRenewalUnavailable.ts';
import { makeSocketAttempt } from '../Node/makeSocketAttempt.ts';
import {
  nodeRpcErrorFor,
  snapshotFailureCodes,
} from '../Node/nodeRpcErrorFor.ts';
import { actorSocketAccessFailure } from '../Node/openActorSocket.ts';
import { SessionRenewal } from '../Node/SessionRenewal.ts';
import { shouldResetConnectedNode } from '../Node/shouldResetConnectedNode.ts';
import { isDevelopmentSystemStarting } from '../Node/waitForDevelopmentSystem.ts';

import { aggregateNodeNetwork } from './aggregateNodeNetwork.ts';
import type { IAggregateNodeRequest } from './aggregateNodeRequest.ts';
import { makeAggregateRecoveryTransport } from './makeAggregateRecoveryTransport.ts';
import type {
  IAggregateNodeAuthentication,
  IVerifiedAggregateAdmission,
} from './verifiedAggregateAdmission.ts';
type ITicketError = Effect.Error<
  ReturnType<ReturnType<typeof aggregateNodeNetwork>['ticketProgram']>
>;
const connectionFailure = nodeRpcErrorFor([
  'node-discovery-incomplete',
  'node-discovery-blocked',
  'node-signed-out',
  'node-synchronization-blocked',
  'node-authentication-rejected',
  'node-authentication-unavailable',
  'node-credentials-timeout',
  'node-credentials-unavailable',
  'user-authentication-transport-failed',
  'node-local-preparation-timeout',
  'node-backend-timeout',
  'node-backend-unreachable',
  'node-authentication-cancelled',
  'node-authentication-identity-mismatch',
  'node-subscription-timeout',
  'node-subscription-closed',
  'node-subscription-message-invalid',
  'node-projection-initialization-failed',
  'node-checkpoint-conflict',
  'node-state-required',
  'node-baseline-checkpoint-invalid',
  'node-reset-attachment-unsupported',
  'node-reset-attachment-timeout',
  'node-admission-reply-mismatch',
  'node-admission-result-invalid',
  'node-admission-conflict',
  'node-development-history-replaced',
  'node-development-system-starting',
  'node-development-history-mismatch',
  'node-development-registration-stale',
  'node-producer-not-registered',
  'node-replay-incomplete',
  'node-execution-checkpoint-invalid',
  'node-execution-gap',
  'node-outcome-conflict',
  'node-command-final-missing',
  'node-index-invalid',
  ...snapshotFailureCodes,
]);
type IConnectionError =
  | ReturnType<typeof connectionFailure>
  | ITicketError
  | IFrameworkError;
const pushFailure = nodeRpcErrorFor([
  'node-authentication-cancelled',
  'node-offline',
  'node-admission-uncertain',
  'node-signed-out',
  'node-push-blocked',
  'node-development-history-replaced',
  'node-development-history-mismatch',
  'node-development-registration-stale',
  'node-producer-not-registered',
  'node-state-required',
  'node-checkpoint-conflict',
  'node-metadata-missing',
  'node-command-input-missing',
]);
type IPushError = IConnectionError | ReturnType<typeof pushFailure>;

/** Network calls never hold Node's SQLite transaction boundary. */
export class AggregateNodeSynchronization {
  private socket: WebSocket | null = null;
  // Only identity Sessions carry a proof. They can renew even without a deadline.
  private renewal: SessionRenewal | undefined;
  private attempt: ReturnType<typeof makeSocketAttempt> | null = null;
  private stopping: Promise<void> | null = null;
  private pushController: AbortController | null = null;
  private connecting: Promise<Exit.Exit<void, IConnectionError>> | null = null;
  private pending: {
    command: Extract<IAggregateNodeCommand, { nodeId: string }>;
    resolve(result: 'admitted' | 'expired'): void;
    reject(error: unknown): void;
  } | null = null;
  private pushing: Promise<
    Exit.Exit<{ status: 'empty' | 'pushed' }, IPushError>
  > | null = null;
  private stopped = false;
  private verifiedLocalHistory = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private connectingNodeId: string | undefined;

  constructor(
    readonly node: Pick<
      AggregateNode,
      | 'authenticated'
      | 'rejectAuthentication'
      | 'connectionState'
      | 'status'
      | 'synchronizationProgress'
      | 'nextPush'
      | 'admitted'
      | 'admissionRejected'
      | 'reconcile'
      | 'receiveRange'
      | 'definition'
      | 'requiresConfirmedSnapshot'
    >,
    readonly request: IAggregateNodeRequest,
    readonly authentication: Pick<
      IAggregateNodeAuthentication,
      'authenticate' | 'clear'
    >,
    readonly sendForCurrentUser: (send: () => void) => Promise<void>,
    readonly recover?: (failure: unknown, nodeId?: string) => Promise<boolean>,
    readonly telemetry?: {
      enabled(): boolean;
      layer: ReturnType<typeof makeTelemetryLayer>;
    },
    readonly checkHistory?: (
      verified: IVerifiedAggregateAdmission,
    ) => Promise<void>,
    readonly prepareAccessRevocation?: () => Promise<() => void>,
  ) {}

  async enable() {
    await this.stopping;
    this.stopping = null;
    this.stopped = false;
  }

  resume(verified?: IVerifiedAggregateAdmission): Promise<void> {
    return BrowserRpc.run(this.resumeProgram(verified));
  }

  resumeProgram(
    verified?: IVerifiedAggregateAdmission,
  ): Effect.Effect<void, IConnectionError> {
    return Effect.contextWith((context: Context.Context<never>) => {
      const callerSpan = Context.getOption(context, Tracer.ParentSpan);
      if (this.stopped) {
        return Effect.fail(makeZerospinError('node-signed-out'));
      }
      const state = this.node.status();
      const requiresView = this.node.requiresConfirmedSnapshot?.() === true;
      if (state.admissionRejection !== null && !requiresView) {
        return Effect.void;
      }
      const needsView =
        requiresView &&
        (state.failure === null ||
          state.failure.code === 'node-persistence-failed' ||
          state.admissionRejection !== null) &&
        state.authentication !== 'signed-out' &&
        state.authentication !== 'rejected';
      if (state.blockedWork && !needsView) {
        const failure =
          state.failure === null
            ? makeZerospinError('node-synchronization-blocked')
            : makeZerospinError(state.failure);
        if (
          this.recover !== undefined &&
          shouldResetConnectedNode({ failure, attempted: false })
        ) {
          return Effect.tryPromise({
            try: async () => {
              if (!(await this.recover!(failure))) throw failure;
            },
            catch: connectionFailure,
          });
        }
        return Effect.fail(makeZerospinError('node-synchronization-blocked'));
      }
      if (isBrowserOffline()) {
        this.socket?.close();
        this.node.connectionState('offline');
        this.scheduleRetry();
        return Effect.void;
      }
      if (this.connecting !== null) {
        const connecting = this.connecting;
        return Effect.promise(() => connecting).pipe(
          Effect.flatMap(exit =>
            Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.void,
          ),
        );
      }
      // A closing socket may have a Session decision queued behind a delivery.
      // Its close handler owns the retry. Focus cannot cancel that decision.
      if (
        this.socket &&
        this.socket.readyState !== WebSocket.OPEN &&
        this.attempt?.hasQueuedDeliveries()
      ) {
        return Effect.void;
      }
      if (
        this.socket?.readyState === WebSocket.OPEN &&
        !this.renewal?.required
      ) {
        return Effect.void;
      }
      const generation = ++this.generation;
      const previous = this.attempt;
      const attempt = makeSocketAttempt(
        () => generation === this.generation && !this.stopped,
      );
      this.attempt = attempt;
      const telemetry = this.telemetry?.enabled() ? this.telemetry : undefined;
      let onAccessRevoked: (() => void) | undefined;
      const program = Effect.tryPromise({
        try: async () => {
          await previous?.stop();
          onAccessRevoked = await this.prepareAccessRevocation?.();
        },
        catch: connectionFailure,
      }).pipe(
        Effect.flatMap(() =>
          this.connect(
            attempt,
            onAccessRevoked,
            verified,
            telemetry !== undefined,
          ),
        ),
      );
      const connecting = Effect.runPromiseExitWith(context)(
        telemetry === undefined
          ? program
          : program.pipe(
              Effect.withSpan('node.synchronization', {
                root: true,
                attributes: { connectionGeneration: generation },
                links: Option.isSome(callerSpan)
                  ? [
                      {
                        span: callerSpan.value,
                        attributes: { kind: 'causedBy' },
                      },
                    ]
                  : [],
              }),
              Effect.provide(telemetry.layer),
              Effect.provide(Logger.layer([], { mergeWithExisting: false })),
            ),
        {
          signal: attempt.signal,
        },
      ).then<Exit.Exit<void, IConnectionError>>(async exit => {
        if (Exit.isSuccess(exit)) {
          return exit;
        }
        // The failed connect and delivery queue settle before runtime recovery stops the driver.
        const failure = Cause.squash(exit.cause);
        if (
          !this.stopped &&
          generation === this.generation &&
          shouldResetConnectedNode({ failure, attempted: false }) &&
          this.recover !== undefined
        ) {
          await attempt.stop();
          this.connecting = null;
          try {
            if (await this.recover(failure, this.connectingNodeId)) {
              return Exit.succeed(undefined);
            }
          } catch (error) {
            this.node.connectionState('blocked', error);
            return Effect.runPromiseExit(
              Effect.try({
                try: () => {
                  throw error;
                },
                catch: cause => {
                  if (isZerospinError(cause) && !('scope' in cause)) {
                    return cause;
                  }
                  throw cause;
                },
              }),
            );
          }
        }
        return Effect.runPromiseExit(
          Effect.failCause(exit.cause).pipe(
            Effect.tapCause(cause =>
              Effect.gen({ self: this }, function* () {
                if (this.stopped || generation !== this.generation) {
                  return;
                }
                const error = Cause.squash(cause);
                const code =
                  error instanceof Error && 'code' in error
                    ? String(error.code)
                    : null;
                if (code === 'session-access-revoked') onAccessRevoked?.();
                if (
                  code === 'node-authentication-rejected' ||
                  isNodeAdmissionRejected(error)
                ) {
                  yield* Effect.promise(() => this.node.rejectAuthentication());
                  this.node.connectionState('blocked', error);
                  return;
                }
                // A restored identity Session can need renewal before this process has opened a socket.
                const renewable =
                  this.renewal !== undefined ||
                  this.request.localAccountId !== undefined;
                if (code === 'session-access-expired' && renewable) {
                  // A rejected credential sets no new deadline. Keep any socket
                  // challenge and wait for an explicit resume without polling.
                  if (this.retry !== null) clearTimeout(this.retry);
                  this.retry = null;
                  this.node.connectionState('offline', error);
                  return;
                }
                const retryable =
                  isNodeAdmissionBackpressure(error) ||
                  [
                    'node-authentication-unavailable',
                    'node-subscription-timeout',
                    'node-subscription-closed',
                    'node-admission-uncertain',
                    'node-offline',
                  ].includes(String(code));
                if (
                  Cause.hasInterruptsOnly(cause) ||
                  code === 'node-authentication-cancelled'
                ) {
                  return;
                }
                if (
                  !Cause.hasDies(cause) &&
                  (isDevelopmentSystemStarting(this.request.apiUrl, error) ||
                    code === 'session-access-unavailable' ||
                    code === 'node-credentials-timeout' ||
                    (renewable && isRenewalUnavailable(code)) ||
                    code === 'node-authentication-unavailable' ||
                    (this.verifiedLocalHistory &&
                      (code === 'node-backend-timeout' ||
                        code === 'node-backend-unreachable' ||
                        code === 'node-subscription-timeout' ||
                        code === 'node-subscription-closed')) ||
                    (isBrowserOffline() &&
                      (retryable ||
                        code === 'node-backend-timeout' ||
                        code === 'node-backend-unreachable' ||
                        code === 'rpc-invocation-failed' ||
                        code === 'user-authentication-transport-failed')))
                ) {
                  this.node.connectionState('offline', error);
                  this.scheduleRetry();
                  return;
                }
                this.node.connectionState('blocked', error);
              }),
            ),
            Effect.ensuring(Effect.promise(() => attempt.stop())),
          ),
        );
      });
      this.connecting = connecting;
      void connecting
        .finally(() => {
          if (this.connecting === connecting) this.connecting = null;
        })
        .catch(() => undefined);
      return Effect.promise(() => connecting).pipe(
        Effect.flatMap(exit =>
          Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.void,
        ),
      );
    });
  }

  private async verifyRegistration(
    nodeId: string,
    verified: IVerifiedAggregateAdmission,
    create = false,
  ) {
    const { identity, developmentHistory } = verified;
    const registration = await aggregateNodeNetwork(
      this.request,
      verified,
      identity.claims,
    ).register(nodeId, create, developmentHistory?.id);
    if (registration === 'missing') {
      throw makeZerospinError('node-producer-not-registered');
    }
  }

  private connect(
    attempt: ReturnType<typeof makeSocketAttempt>,
    onAccessRevoked: (() => void) | undefined,
    admitted?: IVerifiedAggregateAdmission,
    diagnostics = false,
  ): Effect.Effect<void, IConnectionError> {
    return Effect.gen({ self: this }, function* () {
      this.node.connectionState('authenticating');
      const verified =
        admitted ??
        (yield* Effect.tryPromise({
          try: () => attempt.wait(this.authentication.authenticate()),
          catch: connectionFailure,
        }));
      const expiresAt = verified.renewal
        ? verified.identity.claims.expiresAt
        : undefined;
      if (this.renewal && !this.renewal.accepts(expiresAt)) {
        return yield* makeZerospinError('session-access-expired');
      }
      if (this.checkHistory) {
        yield* Effect.tryPromise({
          try: () => attempt.wait(this.checkHistory!(verified)),
          catch: connectionFailure,
        });
      }
      this.verifiedLocalHistory = verified.developmentHistory !== undefined;
      if (!attempt.active()) return;
      yield* Effect.tryPromise({
        try: () => this.node.authenticated(verified.identity, attempt.active),
        catch: connectionFailure,
      });
      if (!attempt.active()) return;
      const before = yield* Effect.tryPromise({
        try: () => this.node.synchronizationProgress(),
        catch: connectionFailure,
      });
      this.connectingNodeId = before.metadata.nodeId;
      const create =
        !hasAggregateNodeCheckpoint(before.metadata) &&
        before.nodeIndex === 0 &&
        before.pushIndex === 0;
      if (create || verified.developmentHistory !== undefined) {
        yield* Effect.tryPromise({
          try: () =>
            attempt.wait(
              this.verifyRegistration(before.metadata.nodeId, verified, create),
            ),
          catch: connectionFailure,
        });
      }
      const ticketProgram = aggregateNodeNetwork(
        this.request,
        verified,
        verified.identity.claims,
      ).ticketProgram();
      let socketOrTicket = verified.readySocket?.take() ?? verified.ticket;
      if (socketOrTicket === undefined) {
        const issued = yield* diagnostics
          ? ticketProgram.pipe(Effect.withSpan('node.websocket.ticket'))
          : ticketProgram;
        socketOrTicket = issued.ticket;
      }
      delete verified.ticket;
      if (!attempt.active()) {
        if (typeof socketOrTicket !== 'string') socketOrTicket.close();
        return;
      }
      this.renewal = verified.renewal
        ? new SessionRenewal(yield* Clock.Clock, expiresAt)
        : undefined;
      const span = diagnostics
        ? yield* Effect.currentSpan.pipe(Effect.orDie)
        : undefined;
      const context = yield* Effect.context<never>();
      const socketProgram = Effect.tryPromise({
        try: () =>
          this.openSocket(
            attempt,
            onAccessRevoked,
            before,
            verified.identity,
            socketOrTicket,
            span === undefined
              ? undefined
              : (phase, startedAt, outcome, errorCode) => {
                  try {
                    Effect.runSyncWith(context)(
                      Effect.logInfo('Node startup phase').pipe(
                        Effect.annotateLogs({
                          phase,
                          durationMs: performance.now() - startedAt,
                          outcome,
                          ...(errorCode === undefined ? {} : { errorCode }),
                        }),
                        Effect.withParentSpan(span),
                      ),
                    );
                  } catch {
                    /* Diagnostics never change socket readiness. */
                  }
                },
          ),
        catch: connectionFailure,
      });
      yield* diagnostics
        ? socketProgram.pipe(Effect.withSpan('node.websocket.reconcile'))
        : socketProgram;
    });
  }

  private scheduleRetry() {
    if (!this.stopped && this.retry === null) {
      this.retry = setTimeout(() => {
        this.retry = null;
        void this.resume().catch(() => undefined);
      }, 3000);
    }
  }

  /*
   * Bind the Node, install resource pages and private resolutions together, then
   * follow live patches from the installed checkpoint. Page replies resolve the
   * outstanding recovery read without waiting behind it in the delivery queue.
   * The queue orders live patches, admission replies, and transport closure.
   */
  private async openSocket(
    attempt: ReturnType<typeof makeSocketAttempt>,
    onAccessRevoked: (() => void) | undefined,
    before: Awaited<ReturnType<AggregateNode['synchronizationProgress']>>,
    identity: IVerifiedAggregateAdmission['identity'],
    socketOrTicket: WebSocket | string,
    recordStartup?: (
      phase: string,
      startedAt: number,
      outcome: 'ready' | 'failed' | 'cancelled',
      errorCode?: string,
    ) => void,
  ) {
    // 1 — Reject an uninitialized baseline before opening the command stream.
    const checkpoint = before.metadata;
    const generation = this.generation;
    const url = new URL(this.request.apiUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `${url.pathname.replace(/\/$/, '')}/ws-aggregate-session-commands`;
    url.search = '';
    const endpoint = `${url.origin}${url.pathname}`;
    if (typeof socketOrTicket === 'string') {
      url.searchParams.set('ticket', socketOrTicket);
    }
    const socketStartedAt = performance.now();
    let replayStartedAt = socketStartedAt;
    const socket =
      typeof socketOrTicket === 'string' ? new WebSocket(url) : socketOrTicket;
    this.socket = socket;
    const recovery = makeAggregateRecoveryTransport(socket);
    const attachment = {
      ...this.node.definition,
      identity,
      ...recovery,
      nodeId: before.metadata.nodeId,
      assertCurrent: () => {
        if (
          !attempt.active() ||
          this.socket !== socket ||
          this.renewal?.checkDeadline()
        ) {
          throw makeZerospinError(
            this.renewal?.required
              ? 'session-access-expired'
              : 'node-authentication-cancelled',
          );
        }
      },
    };
    attempt.own(() => {
      if (this.socket === socket) this.socket = null;
      socket.close();
    });
    const listen = <K extends keyof WebSocketEventMap>(
      kind: K,
      listener: (event: WebSocketEventMap[K]) => void,
    ) => {
      socket.addEventListener(kind, listener);
      attempt.own(() => socket.removeEventListener(kind, listener));
    };
    await new Promise<void>((resolve, reject) => {
      let opened = false;
      let live = false;
      let following = false;
      let failed = false;
      const fail = (error: unknown) => {
        if (failed || !attempt.active()) return;
        failed = true;
        recovery.reject(error);
        if (!live) {
          recordStartup?.(
            opened ? 'node.replay.complete' : 'node.websocket.open',
            opened ? replayStartedAt : socketStartedAt,
            'failed',
            isZerospinError(error) ? error.code : undefined,
          );
        }
        clearTimeout(timeout);
        socket.close();
        const pending = this.pending;
        this.pending = null;
        // A challenged push owns renewal so a manual request can finish while
        // automatic delivery stays paused. Idle readers use the socket retry.
        const challenged =
          pending !== null &&
          this.renewal?.required &&
          isZerospinError(error) &&
          error.code === 'session-access-expired';
        if (challenged) pending.resolve('expired');
        else pending?.reject(makeZerospinError('node-admission-uncertain'));
        reject(error);
        // A live socket has already resolved its startup promise; notify the outer owner too.
        if (live) {
          void (async () => {
            await attempt.stop();
            if (this.stopped || generation !== this.generation || challenged) {
              return;
            }
            if (
              isZerospinError(error) &&
              (error.code === 'node-admission-uncertain' ||
                error.code === 'node-subscription-closed' ||
                error.code === 'node-subscription-timeout' ||
                error.code === 'session-access-unavailable' ||
                error.code === 'session-access-expired')
            ) {
              // An expired live socket gets one fresh ticket attempt. If that
              // ticket is itself expired, wait for another resume signal.
              this.node.connectionState('offline', error);
              this.scheduleRetry();
              return;
            }
            if (
              shouldResetConnectedNode({ failure: error, attempted: false }) &&
              (await this.recover?.(error, before.metadata.nodeId))
            ) {
              return;
            }
            if (
              isZerospinError(error) &&
              error.code === 'session-access-revoked'
            ) {
              onAccessRevoked?.();
            }
            this.node.connectionState('blocked', error);
          })().catch(failure => this.node.connectionState('blocked', failure));
        }
      };
      const onTimeout = () =>
        fail(makeZerospinError('node-subscription-timeout'));
      let timeout = setTimeout(onTimeout, 15000);
      let resumed = false;
      let retryPublication: ReturnType<typeof setTimeout> | undefined;
      const follow = async () => {
        const progress = await attempt.wait(
          this.node.synchronizationProgress(),
        );
        attachment.assertCurrent();
        if (
          !hasAggregateNodeCheckpoint(progress.metadata) ||
          !progress.confirmedView
        ) {
          throw makeZerospinError('node-execution-checkpoint-invalid');
        }
        following = true;
        socket.send(
          JSON.stringify({
            type: 'follow',
            checkpoint: {
              aggregateIndex: progress.metadata.aggregateIndex,
              dispositionChainHash: progress.metadata.dispositionChainHash,
            },
            outcomeIndex: progress.outcomeIndex,
            view: progress.confirmedView,
          }),
        );
      };
      const reconcile = async (restartDeadline = true) => {
        following = false;
        if (live) this.node.connectionState('offline');
        if (restartDeadline) {
          clearTimeout(timeout);
          timeout = setTimeout(onTimeout, 15000);
        }
        try {
          await attempt.wait(this.node.reconcile(attachment));
          await follow();
        } catch (error) {
          if (
            isZerospinError(error) &&
            (error.code === 'node-push-publication-pending' ||
              error.code === 'actor-initializing')
          ) {
            retryPublication = setTimeout(
              () => void attempt.enqueue(() => reconcile(false)).catch(fail),
              250,
            );
            return;
          }
          throw error;
        }
      };
      attempt.own(() => {
        clearTimeout(timeout);
        clearTimeout(retryPublication);
        recovery.reject(makeZerospinError('node-authentication-cancelled'));
        if (!live && !failed) {
          recordStartup?.(
            opened ? 'node.replay.complete' : 'node.websocket.open',
            opened ? replayStartedAt : socketStartedAt,
            'cancelled',
            'node-authentication-cancelled',
          );
        }
        reject(makeZerospinError('node-authentication-cancelled'));
      });

      // 2 — A current aggregateIndex can coexist with a missing private final.
      const sendResume = () => {
        if (resumed || !attempt.active()) return;
        resumed = true;
        clearTimeout(timeout);
        timeout = setTimeout(onTimeout, 15000);
        socket.send(
          JSON.stringify({
            type: 'resume',
            nodeId: before.metadata.nodeId,
            outcomeIndex: before.outcomeIndex,
            aggregateIndex: checkpoint.aggregateIndex ?? 0,
            dispositionChainHash:
              checkpoint.dispositionChainHash ?? '0'.repeat(64),
          }),
        );
        void attempt.enqueue(reconcile).catch(fail);
      };
      listen('open', () => {
        if (!attempt.active()) return;
        opened = true;
        recordStartup?.('node.websocket.open', socketStartedAt, 'ready');
        replayStartedAt = performance.now();
      });
      if (typeof socketOrTicket !== 'string') {
        opened = true;
        sendResume();
      }

      // 3 — A selected command can identify a push first. Only the matching
      // admission reply releases the outstanding socket request.
      listen('message', event => {
        if (!attempt.active() || failed) return;
        let message;
        try {
          message = Schema.decodeUnknownSync(
            Schema.fromJsonString(AggregateSocketServerMessageSchema),
          )(event.data, { onExcessProperty: 'error' });
          if (
            message.type === 'resourcePage' ||
            message.type === 'pushResolutions'
          ) {
            recovery.receive(message);
            return;
          }
          if (recovery.waiting && message.type === 'initializing') {
            recovery.reject(makeZerospinError('actor-initializing'));
            return;
          }
          if (recovery.waiting && message.type === 'recovery-required') {
            recovery.reject(makeZerospinError('node-checkpoint-conflict'));
            return;
          }
          if (recovery.waiting && message.type === 'state-required') {
            const error = makeZerospinError(
              message.reason === 'node-producer-not-registered'
                ? 'node-producer-not-registered'
                : 'node-state-required',
            );
            recovery.reject(error);
            return;
          }
        } catch (error) {
          fail(error);
          return;
        }
        void attempt
          .enqueue(async () => {
            if (
              failed ||
              generation !== this.generation ||
              this.socket !== socket ||
              this.stopped
            ) {
              return;
            }
            try {
              if (message.type === 'initializing') {
                if (!resumed) clearTimeout(timeout);
                return;
              }
              if (message.type === 'ready') {
                sendResume();
                return;
              }
              if (message.type === 'initialization-failed') {
                throw makeZerospinError({
                  code: 'node-projection-initialization-failed',
                  extra: { code: message.code },
                });
              }
              if (message.type === 'recovery-required') {
                await reconcile();
                return;
              }
              if (message.type === 'livePatch') {
                if (!live || following) return;
                attachment.assertCurrent();
                const { type: _type, resolutions, view, ...range } = message;
                await attempt.wait(
                  this.node.receiveRange(attachment, {
                    range,
                    view,
                    resolutions,
                  }),
                );
                const { metadata } = await attempt.wait(
                  this.node.synchronizationProgress(),
                );
                if (
                  metadata.aggregateIndex !== range.through.aggregateIndex ||
                  metadata.dispositionChainHash !==
                    range.through.dispositionChainHash
                ) {
                  await follow();
                }
                return;
              }
              if (message.type === 'state-required') {
                if (message.reason === 'node-producer-not-registered') {
                  const verified = await attempt.wait(
                    this.authentication.authenticate(),
                  );
                  await attempt.wait(
                    this.verifyRegistration(before.metadata.nodeId, verified),
                  );
                }
                const { type: _type, ...details } = message;
                throw makeZerospinError({
                  code: 'node-state-required',
                  message:
                    message.reason === 'node-identity-mismatch'
                      ? 'The socket ticket belongs to a different node identity.'
                      : message.reason === 'connection-state-invalid'
                        ? 'The server no longer has the admitted connection state for this node.'
                        : 'The server failed while resuming this node. See the backend diagnostics.',
                  extra: details,
                });
              }
              if (message.type === 'aggregateCommandAdmissionFailed') {
                const receipt = message;
                const pending = this.pending;
                if (
                  pending === null ||
                  receipt.pushIndex !== pending.command.pushIndex
                ) {
                  throw makeZerospinError({
                    code: 'node-admission-reply-mismatch',
                  });
                }
                if (
                  !receipt.failure.scope &&
                  isActorSocketAccessReason(receipt.failure.code)
                ) {
                  if (
                    receipt.failure.code === 'session-access-expired' &&
                    this.renewal
                  ) {
                    this.renewal.required = true;
                  }
                  throw makeZerospinError(receipt.failure.code);
                }
                if (isAdmissionUncertain(receipt.failure)) {
                  throw makeZerospinError({ code: 'node-admission-uncertain' });
                }
                if (receipt.failure.code === 'node-producer-not-registered') {
                  const verified = await attempt.wait(
                    this.authentication.authenticate(),
                  );
                  await attempt.wait(
                    this.verifyRegistration(before.metadata.nodeId, verified),
                  );
                  throw makeZerospinError('node-admission-uncertain');
                }
                // Keep the request in flight until the refusal is durable on the originating Node.
                await attempt.wait(
                  this.node.admissionRejected({
                    sessionId: pending.command.sessionId,
                    sessionIndex: pending.command.sessionIndex,
                    commandName: pending.command.commandName,
                    failure: receipt.failure,
                  }),
                );
                if (!attempt.active() || this.pending !== pending) return;
                this.pending = null;
                pending.reject(receipt.failure);
                throw makeZerospinError({ code: 'node-admission-rejected' });
              } else if (message.type === 'aggregateCommandAdmission') {
                const receipt = message;
                const pending = this.pending;
                if (pending?.command.pushIndex !== receipt.pushIndex) {
                  const { metadata } = await attempt.wait(
                    this.node.synchronizationProgress(),
                  );
                  if (!attempt.active() || this.socket !== socket) return;
                  if (receipt.pushIndex > metadata.admittedThroughPushIndex) {
                    throw makeZerospinError('node-admission-reply-mismatch');
                  }
                }
                await attempt.wait(
                  this.node.admitted(
                    receipt,
                    () =>
                      generation === this.generation &&
                      this.socket === socket &&
                      !this.stopped,
                  ),
                );
                if (
                  generation !== this.generation ||
                  this.socket !== socket ||
                  this.stopped
                ) {
                  return;
                }
                if (
                  pending !== null &&
                  receipt.pushIndex === pending.command.pushIndex
                ) {
                  this.pending = null;
                  pending.resolve('admitted');
                }
              } else if (message.type === 'following') {
                if (!following) {
                  throw makeZerospinError('node-subscription-message-invalid');
                }
                attachment.assertCurrent();
                following = false;
                clearTimeout(timeout);
                live = true;
                recordStartup?.(
                  'node.replay.complete',
                  replayStartedAt,
                  'ready',
                );
                this.node.connectionState('online');
                resolve();
                if (this.node.status().admissionRejection === null) {
                  void this.push().catch(() => undefined);
                }
              } else {
                throw makeZerospinError({
                  code: 'node-subscription-message-invalid',
                });
              }
            } catch (error) {
              fail(error);
            }
          })
          .catch(fail);
      });

      // 5 — Preserve any access refusal ahead of a generic close event.
      listen('error', () => socket.close());
      listen('close', event => {
        if (recovery.waiting) {
          recovery.reject(
            actorSocketAccessFailure(event) ??
              makeZerospinError('node-subscription-closed'),
          );
        }
        // Earlier frames determine the protocol failure before transport closure.
        void attempt
          .enqueue(async () => {
            if (failed || this.stopped) return;
            const accessFailure = actorSocketAccessFailure(event);
            if (accessFailure) {
              if (
                accessFailure.code === 'session-access-expired' &&
                this.renewal
              ) {
                this.renewal.required = true;
              }
              fail(accessFailure);
              return;
            }
            failed = true;
            clearTimeout(timeout);
            if (this.socket === socket) this.socket = null;
            this.pending?.reject(
              makeZerospinError({ code: 'node-admission-uncertain' }),
            );
            this.pending = null;
            if (this.node.status().failure?.code === 'node-offline') {
              this.node.connectionState(
                'offline',
                makeZerospinError('node-offline'),
              );
              this.scheduleRetry();
              return;
            }
            // A failed upgrade hides the HTTP status. Recheck current access with
            // a fresh ticket before resuming replay or pushing pending work.
            const opaqueUpgrade = !opened && event.code === 1006;
            const error = makeZerospinError({
              code: opaqueUpgrade
                ? 'session-access-unavailable'
                : 'node-subscription-closed',
              extra: {
                endpoint,
                phase: live ? 'live' : opened ? 'replaying' : 'connecting',
                closeCode: event.code,
                closeReason: event.reason,
                wasClean: event.wasClean,
              },
            });
            if (!live) {
              recordStartup?.(
                opened ? 'node.replay.complete' : 'node.websocket.open',
                opened ? replayStartedAt : socketStartedAt,
                'failed',
                error.code,
              );
              reject(error);
              return;
            }
            // A dropped socket can hide a committed admission even while the browser is online.
            if (
              !event.wasClean ||
              isBrowserOffline() ||
              this.verifiedLocalHistory
            ) {
              this.node.connectionState('offline', error);
              this.scheduleRetry();
            } else {
              this.node.connectionState('blocked', error);
            }
          })
          .catch(fail);
      });
    });
  }

  push(manual = false): Promise<{ status: 'empty' | 'pushed' }> {
    return BrowserRpc.run(this.pushProgram(manual));
  }

  /*
   * Serialize AggregateNode submissions over the live Actor socket.
   * 1. Join an active push or resume synchronization.
   * 2. Read one eligible original at a time.
   * 3. Wait for its admission reply before advancing.
   * 4. Share this run's result and release only its own cancellation handle.
   */
  pushProgram(
    manual = false,
  ): Effect.Effect<{ status: 'empty' | 'pushed' }, IPushError> {
    return Effect.suspend(() => {
      // 1 — The socket has one pending admission slot shared by attached tabs.
      if (this.pushing !== null) {
        const pushing = this.pushing;
        return Effect.promise(() => pushing).pipe(
          Effect.flatMap(exit =>
            Exit.isFailure(exit)
              ? Effect.failCause(exit.cause)
              : Effect.succeed(exit.value),
          ),
        );
      }
      const program = Effect.fn('AggregateNodeSynchronization.pushOriginals')(
        { self: this },
        function* () {
          let selected: { nodeId: string; pushIndex: number } | undefined;
          for (;;) {
            yield* this.resumeProgram();
            if (this.stopped) {
              return yield* makeZerospinError('node-signed-out');
            }
            if (isBrowserOffline()) {
              return yield* makeZerospinError('node-offline');
            }

            // 2 — Renew only for an eligible push. Replay can cover this original
            // while renewing, so read the durable producer again before sending.
            const command = yield* Effect.tryPromise({
              try: signal =>
                awaitConnectionStep(this.node.nextPush(manual), signal),
              catch: pushFailure,
            });
            if (command === null) return { status: 'empty' as const };
            if (manual) {
              // Replay may already cover the requested position. Never spend a
              // single manual push on the next original or a different producer.
              selected ??= command;
              if (
                command.nodeId !== selected.nodeId ||
                command.pushIndex !== selected.pushIndex
              ) {
                return { status: 'empty' as const };
              }
            }
            if (this.stopped) {
              return yield* makeZerospinError('node-signed-out');
            }
            const socket = this.socket;
            if (socket?.readyState !== WebSocket.OPEN) {
              return yield* makeZerospinError('node-offline');
            }
            if (this.renewal?.checkDeadline()) continue;
            const {
              nodeId,
              pushIndex,
              commandName,
              payload,
              contractVersion,
              aggregateVersion,
              actorName,
              actorVersion,
              claims,
              sessionName,
            } = command;

            // 3 — Timeout leaves the assignment uncertain. Retry the same pushIndex.
            const result = yield* Effect.tryPromise({
              try: signal =>
                new Promise<'admitted' | 'expired'>((resolve, reject) => {
                  const timeout = setTimeout(() => {
                    // A late challenge must wake the socket retry once this push stops waiting.
                    if (this.pending?.command === command) this.pending = null;
                    socket.close();
                    reject(
                      makeZerospinError({ code: 'node-admission-uncertain' }),
                    );
                  }, 15000);
                  this.pending = {
                    command,
                    resolve: result => {
                      clearTimeout(timeout);
                      resolve(result);
                    },
                    reject: error => {
                      clearTimeout(timeout);
                      reject(error);
                    },
                  };
                  void this.sendForCurrentUser(() => {
                    if (
                      this.stopped ||
                      this.socket !== socket ||
                      signal.aborted
                    ) {
                      throw makeZerospinError('node-signed-out');
                    }
                    // The account check can outlast the push or its credentials.
                    if (this.pending?.command !== command) return;
                    if (this.renewal?.checkDeadline()) {
                      this.pending.resolve('expired');
                      this.pending = null;
                      return;
                    }
                    socket.send(
                      JSON.stringify({
                        type: 'pushAggregateCommand',
                        command: {
                          nodeId,
                          pushIndex,
                          commandName,
                          payload,
                          contractVersion,
                          aggregateId: command.aggregateId,
                          aggregateName: command.aggregateName,
                          aggregateVersion,
                          actorName,
                          actorVersion,
                          claims,
                          sessionName,
                          sessionId: command.sessionId,
                          sessionIndex: command.sessionIndex,
                        },
                      }),
                    );
                  }).catch(error => {
                    clearTimeout(timeout);
                    if (this.pending?.command === command) this.pending = null;
                    reject(error);
                  });
                }),
              catch: pushFailure,
            });
            if (result === 'expired') continue;
            if (manual) return { status: 'pushed' as const };
          }
        },
      )();

      // 4 — stop() owns cancellation even if the initiating tab goes away.
      const controller = new AbortController();
      this.pushController = controller;
      const pushing = Effect.runPromiseExit(program, {
        signal: controller.signal,
      });
      this.pushing = pushing;
      void pushing
        .finally(() => {
          if (this.pushing === pushing) {
            this.pushing = null;
            if (this.pushController === controller) this.pushController = null;
          }
        })
        .catch(() => undefined);
      return Effect.promise(() => pushing).pipe(
        Effect.flatMap(exit =>
          Exit.isFailure(exit)
            ? Effect.failCause(exit.cause)
            : Effect.succeed(exit.value),
        ),
      );
    });
  }

  stop(): Promise<void> {
    if (this.stopping !== null) return this.stopping;
    this.stopped = true;
    this.generation += 1;
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    this.authentication.clear();
    this.pushController?.abort();
    this.pushController = null;
    this.pending?.reject(makeZerospinError('node-signed-out'));
    this.pending = null;
    const attempt = this.attempt;
    this.attempt = null;
    const retired = attempt?.stop();
    const connecting = this.connecting;
    const pushing = this.pushing;
    const stopping = (async (): Promise<void> => {
      let failure: unknown;
      let failed = false;
      try {
        await retired;
      } catch (error) {
        failed = true;
        failure = error;
      }
      await connecting;
      await pushing;
      this.connecting = null;
      this.pushing = null;
      this.socket = null;
      if (failed) return Promise.reject(failure);
    })();
    this.stopping = stopping;
    return stopping;
  }
}
