import {
  actorSocketAccessCodes,
  isActorSocketAccessReason,
} from '@zerospin/core/Node/ActorSocketReadinessSchema';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import type { Connection, WSMessage } from 'partyserver';

import { reportActorInitialization } from '../projection/reportActorInitialization.js';
import { SessionAdmissionSchema } from '../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';

import { connectionLocks } from './connectionLocks.js';
import { flush, replay } from './delivery.js';
import type {
  IDelivery,
  ILive,
  IReplaying,
  ISocketOptions,
  IState,
} from './types.js';

const decodeTicket = Schema.decodeUnknownResult(
  Schema.fromJsonString(SessionAdmissionSchema),
  { onExcessProperty: 'error' },
);
type ISocket = Connection<IState>;

/**
 * An attachment owns both delivery cursors. The only in-memory coordination
 * is a running flush per socket. The alarm can reconstruct all work after eviction.
 */
export function makeActorSocket<K, C, P>(options: ISocketOptions<K, C, P>) {
  const { db, history, alarms, getConnection, getConnections, sourceKey } =
    options;
  const locks = connectionLocks(db);
  const running = new WeakSet<ISocket>();
  const closing = new WeakSet<ISocket>();
  const opening = new Set<string>();
  function attached(socket: ISocket) {
    return (
      !closing.has(socket) &&
      socket.readyState === 1 &&
      getConnection(socket.id) === socket
    );
  }
  function close(socket: ISocket, code?: number, reason?: string) {
    const current = getConnection(socket.id);
    if ((current && current !== socket) || closing.has(socket)) return;
    closing.add(socket);
    const lock = locks.find(socket.id);
    function detach() {
      try {
        socket.setState(null);
      } finally {
        if (code && socket.readyState === 1) socket.close(code, reason);
      }
    }
    if (lock && options.hasMembershipProjection(sourceKey(lock))) {
      // Keep the lock until withdrawal is acknowledged. Arm recovery before
      // clearing the attachment, which marks the lock as ready to withdraw.
      alarms.start(alarms.commitWithRecovery(Effect.sync(detach)));
    } else {
      try {
        detach();
      } finally {
        locks.remove(socket.id);
      }
    }
  }
  function invalid(socket: ISocket, reason = 'connection-state-invalid') {
    if (!attached(socket)) return;
    try {
      socket.send(JSON.stringify({ type: 'state-required', reason }));
    } finally {
      close(socket, 4003, 'state-required');
    }
  }
  function fail(socket: ISocket, error: unknown) {
    if (!attached(socket)) return;
    const code = Schema.is(Schema.Struct({ code: Schema.String }))(error)
      ? error.code
      : 'session-access-unavailable';
    if (code === 'node-admission-identity-mismatch') {
      return invalid(socket, 'node-identity-mismatch');
    }
    if (code === 'node-recovery-checkpoint-invalid') return invalid(socket);
    const reason = isActorSocketAccessReason(code)
      ? code
      : 'session-access-unavailable';
    close(socket, actorSocketAccessCodes[reason], reason);
  }
  function protect(
    socket: ISocket,
    operation: Effect.Effect<unknown, unknown>,
  ) {
    return operation.pipe(
      Effect.asVoid,
      Effect.catchCause(cause =>
        Effect.sync(() => {
          const failure = cause.reasons[0];
          fail(socket, failure?._tag === 'Fail' ? failure.error : undefined);
        }),
      ),
    );
  }
  function delivery(
    connection: ISocket,
    state: ILive | IReplaying,
  ): IDelivery<K, C> | undefined {
    const lock = locks.read(connection.id, state);
    if (!lock) {
      invalid(connection);
      return;
    }
    const key = sourceKey(state);
    return {
      connection,
      lock,
      history,
      deliverOriginalHistory: options.deliverOriginalHistory !== false,
      sourceKey: key,
      indexField: options.indexField,
      toRow: options.toRow,
      authorize: () => options.authorize(key, state),
      close: (code, reason) => close(connection, code, reason),
      commitWithRecovery: alarms.commitWithRecovery,
      isCurrent: () => {
        const current = connection.state;
        // Every replacement invalidates a pending grant, including an unsubscribe
        // followed by a new subscription at exactly the previous position.
        if (!attached(connection) || current !== state) return false;
        if (!locks.read(connection.id, current)) {
          invalid(connection);
          return false;
        }
        if (
          current.claims.expiresAt !== undefined &&
          current.claims.expiresAt <= Date.now()
        ) {
          close(connection, 4001, 'session-access-expired');
          return false;
        }
        return true;
      },
    };
  }
  function pending(socket: ISocket) {
    const state = socket.state;
    if (state?.phase !== 'live' || socket.readyState !== 1) return false;
    const head = history.readHead(sourceKey(state));
    return (
      !head ||
      head.ownerIndex !== state.deliveredThrough ||
      (options.deliverOriginalHistory !== false &&
        state.historyDeliveredThrough !== null &&
        state.historyDeliveredThrough !== history.readTip())
    );
  }
  function start(socket: ISocket) {
    if (running.has(socket) || !pending(socket)) return;
    running.add(socket);
    const drain = Effect.gen(function* () {
      while (attached(socket) && pending(socket)) {
        const state = socket.state;
        if (state?.phase !== 'live') return;
        const props = delivery(socket, state);
        if (!props) return;
        yield* flush({ ...props, state }).pipe(
          Effect.catchCause(cause =>
            props.isCurrent() ? Effect.failCause(cause) : Effect.void,
          ),
        );
        if (props.isCurrent() && pending(socket)) {
          close(socket, 1011, 'session-replay-gap');
          return;
        }
      }
    });
    alarms.start(
      protect(socket, drain).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            running.delete(socket);
            if (attached(socket) && pending(socket)) start(socket);
          }),
        ),
      ),
    );
  }
  function wake() {
    for (const socket of getConnections<IState>()) {
      try {
        start(socket);
      } catch {
        // A broken attachment cannot fail the durable append or stop another socket.
        try {
          close(socket, 1011, 'session-delivery-unavailable');
        } catch {
          /* Already disconnected. */
        }
      }
    }
  }
  const detachedLocks = () =>
    locks.list().filter(({ connectionId }) => {
      const connection = getConnection<IState>(connectionId);
      return connection?.readyState !== 1 || !connection.state;
    });
  alarms.attach({
    readNextWakeAt() {
      for (const socket of getConnections<IState>()) {
        if (pending(socket)) return Date.now() + 1000;
      }
      return null;
    },
    background: () => [wake],
  });
  options.recovery.register(
    'withdrawSessionDemand',
    Effect.gen(function* () {
      const exits = yield* Effect.forEach(
        detachedLocks().filter(
          ({ connectionId }) => !opening.has(connectionId),
        ),
        lock =>
          Effect.gen(function* () {
            const key = sourceKey(lock);
            if (options.hasMembershipProjection(key)) {
              yield* options.setSessionDemand(key, lock.connectionId, false);
            }
            locks.remove(lock.connectionId);
          }).pipe(Effect.exit),
        { concurrency: 'unbounded' },
      );
      const failure = exits.find(Exit.isFailure);
      if (failure) return yield* Effect.failCause(failure.cause);
    }),
    () => detachedLocks().length > 0,
  );

  const connect = (socket: ISocket, request: Request) =>
    protect(
      socket,
      Effect.gen(function* () {
        const ticket = decodeTicket(
          request.headers.get('x-zerospin-admission'),
        );
        const admitted =
          ticket._tag === 'Success' ? options.admit(ticket.success) : null;
        if (!admitted) {
          close(socket, 4004, 'session-admission-invalid');
          return;
        }
        if (!attached(socket)) return;
        opening.add(socket.id);
        const state = yield* Effect.gen(function* () {
          const key = sourceKey(admitted.admission);
          const tracked = options.hasMembershipProjection(key);
          const install = locks.install({ id: socket.id, ...admitted });
          const state = yield* tracked
            ? alarms.commitWithRecovery(install)
            : install;
          if (tracked) yield* options.setSessionDemand(key, socket.id, true);
          if (!attached(socket)) return;
          socket.setState(state);
          return state;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              opening.delete(socket.id);
            }),
          ),
        );
        if (!state) return;
        const { binding } = state;
        function report(
          status: Effect.Success<ReturnType<typeof options.status>>,
        ) {
          if (!attached(socket) || socket.state?.binding !== binding) {
            return;
          }
          reportActorInitialization(socket, status, current =>
            socket.setState({ ...current, phase: 'awaiting-resume' }),
          );
        }
        report({ status: 'initializing' });
        // Install before reading: a ready notification can race the remote status reply.
        alarms.start(
          options.status(sourceKey(state)).pipe(
            Effect.tap(status =>
              Effect.sync(() => {
                if (status.status !== 'initializing') report(status);
              }),
            ),
            Effect.asVoid,
            Effect.catchCause(cause =>
              Effect.sync(() => {
                const failure = cause.reasons[0];
                if (socket.state?.phase === 'initializing') {
                  fail(
                    socket,
                    failure?._tag === 'Fail' ? failure.error : undefined,
                  );
                }
              }),
            ),
          ),
        );
      }),
    );

  const message = (socket: ISocket, raw: WSMessage) =>
    protect(
      socket,
      Effect.gen(function* () {
        const state = socket.state;
        if (!attached(socket)) return;
        const request = options.decode(raw);
        if (!request || !state || !locks.read(socket.id, state)) {
          invalid(socket);
          return;
        }
        if (
          request.type === 'resume' &&
          (state.phase === 'awaiting-resume' ||
            (state.phase === 'live' &&
              state.nodeId === request.nodeId &&
              state.admissionPushIndex === null))
        ) {
          if (
            state.issuedNodeId !== null &&
            state.issuedNodeId !== request.nodeId
          ) {
            invalid(socket, 'node-identity-mismatch');
            return;
          }
          const replaying: IReplaying = {
            ...state,
            // A fresh reference fences a delayed live check even when the new
            // resume reaches the very same cursors. Other state updates retain it.
            claims: { ...state.claims },
            phase: 'replaying',
            nodeId: request.nodeId,
          };
          socket.setState(replaying);
          const props = delivery(socket, replaying);
          if (!props) return;
          yield* Effect.gen(function* () {
            const registered = yield* options.register(
              props.sourceKey,
              replaying,
            );
            if (!props.isCurrent()) return;
            if (!registered) {
              invalid(socket, 'node-producer-not-registered');
              return;
            }
            yield* replay({ ...props, state: replaying, resume: request });
          }).pipe(
            Effect.catchCause(cause =>
              props.isCurrent() ? Effect.failCause(cause) : Effect.void,
            ),
          );
          start(socket);
          return;
        }
        if (state.phase !== 'live') {
          invalid(socket);
          return;
        }
        if (
          request.type === 'subscribeHistory' ||
          request.type === 'unsubscribeHistory'
        ) {
          const cursor =
            request.type === 'subscribeHistory'
              ? request.afterActorCommandIndex
              : null;
          if (
            cursor !== null &&
            (!Number.isSafeInteger(cursor) || cursor > history.readTip())
          ) {
            invalid(socket);
            return;
          }
          // Behind-tip subscriptions need the same durable wake as a fresh append.
          yield* alarms.commitWithRecovery(
            Effect.sync(() => {
              const current = socket.state;
              if (
                attached(socket) &&
                current?.phase === 'live' &&
                current.claims === state.claims &&
                current.binding === state.binding
              ) {
                socket.setState({
                  ...current,
                  historyDeliveredThrough: cursor,
                });
              }
            }),
          );
          start(socket);
          return;
        }
        if (request.type !== 'push' || state.admissionPushIndex !== null) {
          invalid(socket);
          return;
        }
        const props = delivery(socket, state);
        if (!props || !props.isCurrent()) return;
        socket.setState({ ...state, admissionPushIndex: request.pushIndex });
        const reply = yield* options.push(
          props.sourceKey,
          state,
          props.lock,
          request.command,
        );
        const current = socket.state;
        if (
          !attached(socket) ||
          current?.phase !== 'live' ||
          current.binding !== state.binding ||
          current.claims !== state.claims ||
          current.admissionPushIndex !== request.pushIndex
        ) {
          return;
        }
        if (!locks.read(socket.id, current)) {
          invalid(socket);
          return;
        }
        socket.send(JSON.stringify(reply));
        socket.setState({ ...current, admissionPushIndex: null });
      }),
    );
  return { connect, message, close, wake };
}
