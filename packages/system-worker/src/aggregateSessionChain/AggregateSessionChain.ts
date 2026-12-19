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

  /** Publish only committed output. A failed send affects its connection, never the retained acknowledgement. */
  broadcast(
    rows: readonly IAggregateProjectionBroadcast[],
    connections: readonly Connection<IAggregateSessionConnectionState>[],
    checks: ReadonlyMap<string, 'allowed' | 'revoked' | 'unavailable'>,
  ): void {
    for (const connection of connections) {
      try {
        const state = connection.state;
        if (state === null) continue;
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
      const rows = yield* this.actorHistory.appendExposedCommands(props);
      if (rows.length === 0) return;
      const connections = Array.from(
        this.getConnections<IAggregateSessionConnectionState>(),
      );
      // Check each grant once per batch. Access failure must not undo publication.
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
   * Session reconnects and snapshot publication checks read the retained ActorVAC
   * log. This reader returns a bounded ordered union of missing executions and
   * owned results, with independent cursors, plus the current publication tip.
   *
   * 1. Run the bound domain operation.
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
    // 1 — read the bounded log with the instance-bound database
    return getBrowserCommands({
      ...props,
      db: this.db,
      key: this.key,
      history: this.actorHistory,
    });
  }

  /*
   * The aggregate definition log accepts SystemRepo-forwarded upgrade context.
   * It checks the lock's actor against its bound key and initializes a
   * connection awaiting the client resume cursor.
   *
   * 1. Run the bound domain operation.
   */
  onConnect(
    connection: Connection<IAggregateSessionConnectionState>,
    context: ConnectionContext,
  ) {
    // 1 — run onConnect with the instance-bound dependencies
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
   * The aggregate definition log admits unchanged commands only on its validated live
   * socket and returns admission receipts alongside selected delivery.
   * It handles the initial resume message by replaying missing executions and
   * owned results in one ordered stream before marking the connection live.
   * Invalid state or an unavailable cursor requests a fresh snapshot and closes
   * the socket.
   *
   * 1. Run the bound domain operation.
   */
  onMessage(
    connection: Connection<IAggregateSessionConnectionState>,
    message: WSMessage,
  ): Effect.Effect<void, never, never> {
    // 1 — run onMessage with the instance-bound dependencies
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
