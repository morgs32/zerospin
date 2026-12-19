import type { IDb } from '@zerospin/core/drizzle/types';
import {
  actorSocketAccessCodes,
  isActorSocketAccessReason,
} from '@zerospin/core/Node/ActorSocketReadinessSchema';
import { System } from '@zerospin/core/system/System';
import type { ISystem } from '@zerospin/core/system/types';
import type { IErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';
import {
  type Connection,
  type ConnectionContext,
  type Server,
  type WSMessage,
} from 'partyserver';

import type { AggregateActorHistory } from '../AggregateActorVersionChain/AggregateActorHistory.js';
import { requireSessionGrant } from '../AggregateChain/sessionAccess.js';
import type { IAggregateProjectionKey } from '../aggregateProjection/resolveAggregateProjectionView.js';
import type { IAggregateProjectionBroadcast } from '../aggregateProjection/types.js';
import { filterAggregateBrowserCommand } from '../filterAggregateBrowserCommand/filterAggregateBrowserCommand.js';
import { AggregateProjectionReposLive } from '../repoServices/AggregateProjectionReposLive.js';

import type {
  IAggregateAgentExposedPublication,
  IAggregateExposedPublication,
} from './aggregateExposedPublication.js';
import type { IAggregateSessionConnectionState } from './connectionState.js';
import { disposeConnection } from './disposeConnection.js';
import {
  getBrowserCommands,
  type getExecutionBrowserCommands,
  type IAggregateExecutionReplayProps,
} from './getBrowserCommands/getBrowserCommands.js';
import { onConnect } from './onConnect/onConnect.js';
import { onMessage } from './onMessage/onMessage.js';
import { readAggregateConnectionCapabilities } from './readAggregateConnectionCapabilities.js';

export type IExecutionBrowserCommandsRpc = IRpcEnvelope<
  Effect.Success<ReturnType<typeof getExecutionBrowserCommands>>,
  IErrorJson<Effect.Error<ReturnType<typeof getExecutionBrowserCommands>>>
>;
export type IBrowserCommandsRpc = IRpcEnvelope<
  Effect.Success<ReturnType<typeof getBrowserCommands>>,
  IErrorJson<Effect.Error<ReturnType<typeof getBrowserCommands>>>
>;

export class AggregateSessionChain {
  readonly db: IDb;
  readonly actorHistory: AggregateActorHistory;
  readonly key: Extract<IAggregateProjectionKey, { actorName: string }>;
  readonly system: ISystem;
  readonly getConnections: Server['getConnections'];

  constructor(props: {
    actorHistory: AggregateActorHistory;
    db: IDb;
    key: Extract<IAggregateProjectionKey, { actorName: string }>;
    system: ISystem;
    getConnections: Server['getConnections'];
  }) {
    const { db, key, system, getConnections } = props;

    this.db = db;
    this.actorHistory = props.actorHistory;
    this.key = key;
    this.system = system;
    this.getConnections = getConnections;
  }

  /*
   * Deliver committed Aggregate publications to authorized live sockets.
   * Failure on one connection cannot undo history or interrupt another.
   *
   * 1. Check the saved capabilities and batch grant decision.
   * 2. Enforce order for protected connections.
   * 3. Filter each output and record its delivery.
   * 4. Dispose a failed connection independently.
   */
  broadcast(
    rows: readonly IAggregateProjectionBroadcast[],
    connections: readonly Connection<IAggregateSessionConnectionState>[],
    checks: ReadonlyMap<string, 'allowed' | 'revoked' | 'unavailable'>,
  ): void {
    for (const connection of connections) {
      try {
        const state = connection.state;
        if (state === null) continue;

        // 1 — The socket can change phase while the grant check waits.
        const capabilities = Effect.runSync(
          readAggregateConnectionCapabilities({
            db: this.db,
            key: this.key,
            connectionId: connection.id,
            admission: state,
          }).pipe(Effect.provideService(System, this.system)),
        );
        if (capabilities === null) {
          try {
            connection.send(
              JSON.stringify({
                type: 'state-required',
                reason: 'connection-state-invalid',
              }),
            );
          } finally {
            disposeConnection({
              db: this.db,
              key: this.key,
              connection,
              code: 4003,
              reason: 'state-required',
            });
          }
          continue;
        }
        // Replay checks its own fixed pages. A resumed socket can already have
        // crossed this broadcast while the grant read was in flight.
        if (state.phase === 'replaying') continue;
        if (
          state.grantId !== undefined &&
          checks.get(state.grantId) !== 'allowed'
        ) {
          const reason =
            checks.get(state.grantId) === 'revoked'
              ? 'session-access-revoked'
              : 'session-access-unavailable';
          disposeConnection({
            db: this.db,
            key: this.key,
            connection,
            code: actorSocketAccessCodes[reason],
            reason,
          });
          continue;
        }

        // 2 — Skip positions replay already covered. A gap requires a fresh resume.
        if (state.phase === 'live') {
          let deliveredThrough = state.deliveredThrough;
          for (const { output, commandResolution } of rows) {
            if (deliveredThrough !== undefined) {
              if (output.aggregateIndex <= deliveredThrough) continue;
              if (output.aggregateIndex !== deliveredThrough + 1) {
                disposeConnection({
                  db: this.db,
                  key: this.key,
                  connection,
                  code: 1011,
                  reason: 'aggregate-session-replay-required',
                });
                break;
              }
            }

            // 3 — Sessions sharing a projection need separate private results.
            const ownsCompletion =
              commandResolution !== null &&
              isEqual(commandResolution.claims, state.claims) &&
              commandResolution.sessionName === state.sessionName &&
              commandResolution.nodeId === state.nodeId;
            const delivered = Effect.runSync(
              filterAggregateBrowserCommand({
                modelNames: capabilities.modelNames,
                output: {
                  ...output,
                  failure: ownsCompletion ? output.failure : null,
                },
                ...(ownsCompletion && {
                  pushIndex: commandResolution.pushIndex,
                }),
              }),
            );
            connection.send(
              JSON.stringify({ type: 'commands', commands: [delivered] }),
            );
            if (deliveredThrough !== undefined) {
              deliveredThrough = output.aggregateIndex;
            }
          }
          if (
            connection.readyState === 1 &&
            deliveredThrough !== undefined &&
            deliveredThrough !== state.deliveredThrough
          ) {
            connection.setState({ ...state, deliveredThrough });
          }
        }

        // 4 — A failed send leaves the retained page available for recovery.
      } catch {
        try {
          disposeConnection({
            db: this.db,
            key: this.key,
            connection,
            code: 1011,
            reason: 'aggregate-session-command-send-failed',
          });
        } catch {
          /* Connection disposal is already outside business commit. */
        }
      }
    }
  }

  /*
   * AggregateActorVersionChain retains selected history before checking
   * which connections may see the new batch.
   *
   * 1. Commit fresh publications.
   * 2. Resolve each active grant once.
   * 3. Pass the decisions to live delivery.
   */
  appendExposedCommands(props: {
    sourceKey: IAggregateProjectionKey;
    commands: readonly (
      | IAggregateExposedPublication
      | IAggregateAgentExposedPublication
    )[];
  }): Effect.Effect<
    void,
    Effect.Error<ReturnType<AggregateActorHistory['appendExposedCommands']>>
  > {
    return Effect.gen({ self: this }, function* () {
      // 1 — A covered retry has nothing left to broadcast.
      const rows = yield* this.actorHistory.appendExposedCommands(props);
      if (rows.length === 0) return;
      const connections = Array.from(
        this.getConnections<IAggregateSessionConnectionState>(),
      );

      // 2 — An outage closes affected sockets for retry without undoing publication.
      const checks = new Map<string, 'allowed' | 'revoked' | 'unavailable'>();
      for (const connection of connections) {
        const state = connection.state;
        if (state?.grantId === undefined || checks.has(state.grantId)) continue;
        const check = yield* requireSessionGrant({
          ...this.key,
          claims: state.claims,
          grantId: state.grantId,
        }).pipe(Effect.provide(AggregateProjectionReposLive), Effect.exit);
        checks.set(
          state.grantId,
          check._tag === 'Success'
            ? 'allowed'
            : check.cause.reasons.some(
                  reason =>
                    Cause.isFailReason(reason) &&
                    reason.error.code === 'session-access-revoked',
                )
              ? 'revoked'
              : 'unavailable',
        );
      }

      // 3 — Recheck the connection state after the asynchronous grant reads.
      this.broadcast(rows, connections, checks);
    });
  }

  getCheckpoint(props: { aggregateIndex: number }) {
    return this.actorHistory.getCheckpoint(props.aggregateIndex);
  }

  getResolvedThrough(
    props: Parameters<AggregateActorHistory['getResolvedThrough']>[0],
  ) {
    return this.actorHistory.getResolvedThrough({
      nodeId: props.nodeId,
      sessionName: props.sessionName,
      actorName: props.actorName,
      actorVersion: props.actorVersion,
      claims: props.claims,
      throughAggregateIndex: props.throughAggregateIndex,
    });
  }

  /*
   * Reconnects may need private results that precede the public cursor.
   * Read both streams from the history bound to this Actor and user.
   */
  getBrowserCommands(
    props: Omit<IAggregateExecutionReplayProps, 'db' | 'key' | 'history'>,
  ): ReturnType<typeof getExecutionBrowserCommands>;

  getBrowserCommands(
    props: Omit<
      Parameters<typeof getBrowserCommands>[0],
      'db' | 'key' | 'history'
    >,
  ): ReturnType<typeof getBrowserCommands>;

  getBrowserCommands(
    props: Omit<
      Parameters<typeof getBrowserCommands>[0],
      'db' | 'key' | 'history'
    >,
  ) {
    return getBrowserCommands({
      ...props,
      db: this.db,
      key: this.key,
      history: this.actorHistory,
    });
  }

  /* Bind the forwarded Actor lock before accepting the Node's resume cursors. */
  onConnect(
    connection: Connection<IAggregateSessionConnectionState>,
    context: ConnectionContext,
  ) {
    return onConnect({
      connection,
      request: context.request,
      key: this.key,
      db: this.db,
    });
  }

  onClose(connection: Connection): void {
    disposeConnection({ db: this.db, key: this.key, connection });
  }

  onError(connection: Connection, error: unknown) {
    return Effect.logError('Aggregate socket failed', error).pipe(
      Effect.ensuring(
        Effect.sync(() =>
          disposeConnection({
            db: this.db,
            key: this.key,
            connection,
            code: 1011,
            reason: 'aggregate-session-socket-error',
          }),
        ),
      ),
    );
  }

  /*
   * Dispatch resume or push according to the socket phase. Access failures
   * keep their own close reason so the Node can distinguish a retryable
   * outage from revocation or an invalid replay cursor.
   */
  onMessage(
    connection: Connection<IAggregateSessionConnectionState>,
    message: WSMessage,
  ): Effect.Effect<void, never, never> {
    return onMessage({
      connection,
      message,
      db: this.db,
      key: this.key,
      history: this.actorHistory,
    }).pipe(
      Effect.provideService(System, this.system),
      Effect.provide(AggregateProjectionReposLive),
      Effect.catch(error => {
        const reason = error.code;
        if (!isActorSocketAccessReason(reason)) return Effect.fail(error);
        return Effect.sync(() =>
          disposeConnection({
            db: this.db,
            key: this.key,
            connection,
            code: actorSocketAccessCodes[reason],
            reason,
          }),
        );
      }),
      Effect.catchCause(cause =>
        Effect.logError('Aggregate socket synchronization failed', cause).pipe(
          Effect.andThen(
            Effect.sync(() => {
              try {
                connection.send(
                  JSON.stringify({
                    type: 'state-required',
                    reason: 'server-failure',
                  }),
                );
              } finally {
                disposeConnection({
                  db: this.db,
                  key: this.key,
                  connection,
                  code: 4003,
                  reason: 'state-required',
                });
              }
            }),
          ),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (connection.readyState !== 1) {
            this.onClose(connection);
          }
        }),
      ),
    );
  }
}
