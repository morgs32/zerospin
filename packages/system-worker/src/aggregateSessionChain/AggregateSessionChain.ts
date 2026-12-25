import type { IDb } from '@zerospin/core/drizzle/types';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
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
import {
  type Connection,
  type ConnectionContext,
  type Server,
  type WSMessage,
} from 'partyserver';

import type { AggregateActorHistory } from '../AggregateActorVersionChain/AggregateActorHistory.js';
import { requireProjectionSessionAccess } from '../AggregateChain/requireSessionAccess.js';
import type { IAggregateProjectionKey } from '../aggregateProjection/resolveAggregateProjectionView.js';
import type { IAggregateProjectionBroadcast } from '../aggregateProjection/types.js';
import { filterAggregateBrowserCommand } from '../filterAggregateBrowserCommand/filterAggregateBrowserCommand.js';
import { AggregateProjectionReposLive } from '../repoServices/AggregateProjectionReposLive.js';

import type { IAggregateExposedPublication } from './aggregateExposedPublication.js';
import {
  sameActorAttachment,
  type IAggregateSessionConnectionState,
} from './connectionState.js';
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
  readonly getConnection: Server['getConnection'];
  readonly getConnections: Server['getConnections'];

  constructor(props: {
    actorHistory: AggregateActorHistory;
    db: IDb;
    key: Extract<IAggregateProjectionKey, { actorName: string }>;
    system: ISystem;
    getConnection: Server['getConnection'];
    getConnections: Server['getConnections'];
  }) {
    const { db, key, system, actorHistory, getConnections, getConnection } =
      props;

    this.db = db;
    this.actorHistory = actorHistory;
    this.key = key;
    this.system = system;
    this.getConnections = getConnections;
    this.getConnection = getConnection;
  }

  private isCurrent(
    connection: Connection<IAggregateSessionConnectionState>,
    admission: IAggregateSessionConnectionState | null,
  ) {
    return (
      connection.readyState === 1 &&
      this.getConnection(connection.id) === connection &&
      (admission === null
        ? connection.state === null
        : sameActorAttachment(admission, connection.state))
    );
  }

  /*
   * Deliver committed Aggregate publications to authorized live sockets.
   * Failure on one connection cannot undo history or interrupt another.
   *
   * 1. Revalidate the socket, its attachment and retained capabilities.
   * 2. Enforce order across concurrent publication and replay.
   * 3. Filter each output and record its delivery.
   * 4. Dispose a failed connection independently.
   */
  broadcast(
    rows: readonly IAggregateProjectionBroadcast[],
    connections: readonly {
      connection: Connection<IAggregateSessionConnectionState>;
      admission: IAggregateSessionConnectionState;
    }[],
    refusal: keyof typeof actorSocketAccessCodes | undefined,
  ): void {
    for (const { connection, admission } of connections) {
      try {
        // 1 — Never apply an earlier check to a replacement or a new resume.
        const state = connection.state;
        if (state?.phase !== 'live' || !this.isCurrent(connection, admission)) {
          continue;
        }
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
        if (refusal) {
          disposeConnection({
            db: this.db,
            key: this.key,
            connection,
            code: actorSocketAccessCodes[refusal],
            reason: refusal,
          });
          continue;
        }

        // 2 — Skip publications already delivered by replay. A gap needs a new resume.
        let deliveredThrough = state.deliveredThrough;
        for (const { output, commandResolution } of rows) {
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
          // 3 — Sessions sharing a projection need separate private results.
          const ownsCompletion =
            commandResolution !== null &&
            sameSessionIdentity(commandResolution.claims, state.claims) &&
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
          deliveredThrough = output.aggregateIndex;
        }
        if (
          connection.readyState === 1 &&
          deliveredThrough !== state.deliveredThrough
        ) {
          connection.setState({ ...state, deliveredThrough });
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
   * 2. Check the fixed batch under each distinct policy input.
   * 3. Release it only to the same live attachments.
   */
  appendExposedCommands(props: {
    sourceKey: IAggregateProjectionKey;
    commands: readonly IAggregateExposedPublication[];
  }): Effect.Effect<
    void,
    Effect.Error<ReturnType<AggregateActorHistory['appendExposedCommands']>>
  > {
    return Effect.gen({ self: this }, function* () {
      // 1 — A covered retry has nothing left to broadcast.
      const rows = yield* this.actorHistory.appendExposedCommands(props);
      if (rows.length === 0) return;
      const connections = [];
      for (const connection of this.getConnections<IAggregateSessionConnectionState>()) {
        const admission = connection.state;
        if (admission?.phase === 'live') {
          connections.push({ connection, admission });
        }
      }
      if (!connections.length) return;

      // 2 — An identity Actor can have different authority on each attachment.
      const { aggregateName, aggregateVersion, actorName } = this.key;
      const actor =
        this.system.aggregates[aggregateName]?.releases[aggregateVersion]
          ?.actors[actorName];
      const groups = actor?.authentication?.identity
        ? connections.map(item => [item])
        : [connections];
      for (const group of groups) {
        const check = yield* requireProjectionSessionAccess({
          system: this.system,
          key: this.key,
          admission: group[0]!.admission,
        }).pipe(Effect.exit);

        // 3 — An outage affects only this set of connections, never the publication.
        const reason =
          check._tag === 'Failure' && check.cause.reasons.length === 1
            ? check.cause.reasons[0]
            : undefined;
        const code =
          reason && Cause.isFailReason(reason) ? reason.error.code : undefined;
        this.broadcast(
          rows,
          group,
          check._tag === 'Success'
            ? undefined
            : code && isActorSocketAccessReason(code)
              ? code
              : 'session-access-unavailable',
        );
      }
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
    const current = this.getConnection(connection.id);
    if (current && current !== connection) return;
    disposeConnection({ db: this.db, key: this.key, connection });
  }

  onError(connection: Connection, error: unknown) {
    return Effect.logError('Aggregate socket failed', error).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          const current = this.getConnection(connection.id);
          if (current && current !== connection) return;
          disposeConnection({
            db: this.db,
            key: this.key,
            connection,
            code: 1011,
            reason: 'aggregate-session-socket-error',
          });
        }),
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
    const admission = connection.state;
    const isCurrent = () => this.isCurrent(connection, admission);
    return onMessage({
      connection,
      isCurrent,
      message,
      db: this.db,
      key: this.key,
      history: this.actorHistory,
    }).pipe(
      Effect.provideService(System, this.system),
      Effect.provide(AggregateProjectionReposLive),
      Effect.catch(error => {
        if (!isCurrent()) return Effect.void;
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
              if (!isCurrent()) return;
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
          if (
            connection.readyState !== 1 &&
            this.getConnection(connection.id) === connection
          ) {
            this.onClose(connection);
          }
        }),
      ),
    );
  }
}
