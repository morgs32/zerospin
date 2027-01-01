import { requireUnexpired } from '@zerospin/core/actor/authorizeActor';
import type { ServiceNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import {
  actorSocketAccessCodes,
  isActorSocketAccessReason,
} from '@zerospin/core/Node/ActorSocketReadinessSchema';
import type {
  IServiceCheckpoint,
  IServiceResourcePage,
} from '@zerospin/core/serviceSession/ServiceResourceChangesSchema';
import {
  ServiceSocketClientMessageSchema,
  ServiceSocketServerMessageSchema,
  type IServiceSocketServerMessage,
} from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import { encodeRpcOutcome } from '@zerospin/core/utils/encodeRpcOutcome';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  prettyUnknownFailure,
  PublicFailureSchema,
} from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getLocalServiceVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import { matchesProjection } from '../projection/actorProjection.js';
import type { IActorInitializationStatus } from '../projection/makeActorEnrollment.js';
import { makeWorkerRpcEnvelope } from '../runWorkerInvocation/runWorkerInvocation.js';
import { getServiceChain } from '../ServiceChain/getServiceChain.js';
import { verifyServiceNode } from '../ServiceChain/verifyServiceNode.js';
import { requireServiceAccess } from '../ServiceVersionRepo/requireServiceAccess.js';
import { sessionFailureCode } from '../sessionFailure.js';
import type { makePinnedReads } from '../SystemRepo/releaseUse/makePinnedReads.js';
import {
  SessionAdmissionSchema,
  type ISessionAdmission,
} from '../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';
import {
  readServingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import type { IServiceResourceRead } from './readResourceChanges.js';
import type { IServiceActorVersionKey } from './serviceActorVersionRepoName.js';

type IAdmission = Extract<ISessionAdmission, { kind: 'serviceActor' }>;
type IAttachment = {
  generation: string;
  nodeId: string | null;
  notified: IServiceCheckpoint | null;
  readiness: IActorInitializationStatus['status'];
};

const attachmentPrefix = 'service-session/';
const decodeAdmission = Schema.decodeUnknownOption(
  Schema.fromJsonString(SessionAdmissionSchema),
  { onExcessProperty: 'error' },
);
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServiceSocketClientMessageSchema),
  { onExcessProperty: 'error' },
);
const encode = Schema.encodeSync(
  Schema.fromJsonString(ServiceSocketServerMessageSchema),
);

/** The durable projection head and each socket's last notification recover lost wakes. */
export function serviceRepoSocket<R>(props: {
  ctx: DurableObjectState;
  key: IServiceActorVersionKey;
  activate: () => Promise<void>;
  status: () => IActorInitializationStatus;
  startEnrollment(): Effect.Effect<void, unknown>;
  head: () => IServiceCheckpoint | null;
  recovery: IRecoveryRegistry<R>;
  alarms: Pick<IRepoAlarms<R>, 'attach'>;
  pinnedReads: Pick<ReturnType<typeof makePinnedReads>, 'run'>;
  readResourceChanges(
    input: IServiceResourceRead,
  ): Effect.Effect<IServiceResourcePage, unknown>;
}) {
  const { ctx, key, head, recovery } = props;
  const { kv } = ctx.storage;
  const locks = new WeakMap<WebSocket, Semaphore.Semaphore>();
  const refreshing = new WeakSet<WebSocket>();

  const attachment = (socket: WebSocket): IAttachment | null =>
    socket.deserializeAttachment();
  const admissionFor = (state: IAttachment) =>
    kv.get<IAdmission>(attachmentPrefix + state.generation);
  const isOpen = (socket: WebSocket) => socket.readyState === WebSocket.OPEN;
  const active = () =>
    ctx.getWebSockets().some(socket => isOpen(socket) && attachment(socket));
  const send = (socket: WebSocket, message: IServiceSocketServerMessage) =>
    socket.send(encode(message));

  function close(socket: WebSocket, code: number, reason: string) {
    const state = attachment(socket);
    socket.serializeAttachment(null);
    if (state) kv.delete(attachmentPrefix + state.generation);
    if (socket.readyState !== WebSocket.CLOSED) {
      if (code === 1005 || code === 1006 || code === 1015) socket.close();
      else socket.close(code, reason);
    }
  }

  function lockFor(socket: WebSocket) {
    let lock = locks.get(socket);
    if (!lock) {
      lock = Semaphore.makeUnsafe(1);
      locks.set(socket, lock);
    }
    return lock;
  }

  const requireCurrent = Effect.fn(
    'ServiceActorVersionRepo.requireCurrentSocket',
  )(function* (socket: WebSocket, state: IAttachment, admission: IAdmission) {
    yield* requireUnexpired(admission.claims);
    if (
      !isOpen(socket) ||
      attachment(socket)?.generation !== state.generation ||
      !admissionFor(state)
    ) {
      return yield* makeZerospinError('session-socket-replaced');
    }
    const serving = readServingSystemSpec();
    if (
      serving &&
      serving.services[key.serviceName]?.releases[key.serviceVersion]?.actors[
        key.actorName
      ] !== key.actorVersion
    ) {
      return yield* makeZerospinError('session-access-revoked');
    }
  });

  const authorize = Effect.fn('ServiceActorVersionRepo.authorizeSocket')(
    function* (socket: WebSocket, state: IAttachment, admission: IAdmission) {
      yield* requireCurrent(socket, state, admission);
      yield* requireServiceAccess({ ...key, claims: admission.claims });
      yield* requireCurrent(socket, state, admission);
    },
  );

  function withReleaseUse<A, E>(
    method: string,
    operation: Effect.Effect<A, E>,
  ) {
    return Effect.gen(function* () {
      const envelope = yield* Effect.promise(() =>
        props.pinnedReads.run(method, () =>
          runWorkerPromise(makeWorkerRpcEnvelope(Effect.exit(operation))),
        ),
      );
      const exit = yield* readRpcEnvelope(envelope).pipe(
        Effect.mapError(error =>
          makeZerospinError(
            error.code === 'owner-release-retired'
              ? 'session-access-revoked'
              : 'session-access-unavailable',
          ),
        ),
      );
      if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
      return exit.value;
    }).pipe(
      Effect.catchDefect(error =>
        makeZerospinError({
          code: 'session-access-unavailable',
          cause: prettyUnknownFailure(error),
        }),
      ),
    );
  }

  function withSocket(
    socket: WebSocket,
    operation: (
      state: IAttachment,
      admission: IAdmission,
    ) => Effect.Effect<void, unknown>,
  ) {
    return Effect.gen(function* () {
      const state = attachment(socket);
      const admission = state && admissionFor(state);
      if (!state || !admission || !isOpen(socket)) return;
      const result = yield* encodeRpcOutcome(
        withReleaseUse('serviceSocket', operation(state, admission)),
      );
      if (
        result._tag === 'Success' ||
        attachment(socket)?.generation !== state.generation ||
        !isOpen(socket)
      ) {
        return;
      }

      const reason: string = sessionFailureCode(result.failure);
      if (reason === 'session-socket-replaced') return;
      if (isActorSocketAccessReason(reason)) {
        yield* recovery.commitWithRecovery(
          Effect.sync(() =>
            close(socket, actorSocketAccessCodes[reason], reason),
          ),
        );
        return;
      }
      yield* recovery.commitWithRecovery(
        Effect.sync(() => {
          try {
            send(socket, {
              type: 'state-required',
              reason:
                reason === 'node-admission-identity-mismatch'
                  ? 'node-identity-mismatch'
                  : reason === 'node-identity-mismatch' ||
                      reason === 'node-producer-not-registered' ||
                      reason === 'connection-state-invalid'
                    ? reason
                    : 'server-failure',
            });
          } finally {
            close(socket, 4003, 'state-required');
          }
        }),
      );
    }).pipe(lockFor(socket).withPermits(1));
  }

  function notify(socket: WebSocket, state: IAttachment) {
    const checkpoint = head();
    if (checkpoint === null) {
      throw makeZerospinError('projection-checkpoint-missing');
    }
    send(socket, { type: 'recovery-required', ...checkpoint });
    socket.serializeAttachment({ ...state, notified: checkpoint });
  }

  function needsRefresh(socket: WebSocket) {
    const state = attachment(socket);
    if (!state || !isOpen(socket)) return false;
    return (
      props.status().status !== state.readiness ||
      (state.nodeId !== null && !isEqual(head(), state.notified))
    );
  }

  const refresh = (socket: WebSocket) =>
    withSocket(socket, (state, admission) =>
      Effect.gen(function* () {
        if (!needsRefresh(socket)) return;
        yield* authorize(socket, state, admission);
        const status = props.status();
        if (status.status === 'failed') {
          yield* recovery.commitWithRecovery(
            Effect.sync(() => {
              if (!isOpen(socket)) return;
              try {
                send(socket, {
                  type: 'initialization-failed',
                  code: status.code,
                });
              } finally {
                close(socket, 4004, 'actor-initialization-failed');
              }
            }),
          );
        } else if (status.status !== state.readiness) {
          send(socket, { type: status.status });
          socket.serializeAttachment({ ...state, readiness: status.status });
        } else if (status.status === 'ready' && state.nodeId !== null) {
          notify(socket, state);
        }
      }),
    );

  function wake() {
    for (const socket of ctx.getWebSockets()) {
      if (refreshing.has(socket) || !needsRefresh(socket)) continue;
      refreshing.add(socket);
      recovery.start(
        refresh(socket).pipe(
          Effect.ensuring(Effect.sync(() => refreshing.delete(socket))),
        ),
      );
    }
  }

  recovery.registerDrain(
    'recoverServiceSocketDelivery',
    () => ctx.getWebSockets().some(needsRefresh),
    wake,
  );

  function expiresAt(socket: WebSocket) {
    const state = attachment(socket);
    if (!state || !isOpen(socket)) return Infinity;
    return admissionFor(state)?.claims.expiresAt ?? Infinity;
  }

  props.alarms.attach({
    readNextWakeAt() {
      let next = Infinity;
      for (const socket of ctx.getWebSockets()) {
        const expiration = expiresAt(socket);
        if (expiration < next) next = expiration;
      }
      return Number.isFinite(next) ? next : null;
    },
    wakes() {
      return ctx
        .getWebSockets()
        .filter(socket => expiresAt(socket) <= Date.now())
        .map(socket =>
          recovery.commitWithRecovery(
            Effect.sync(() =>
              close(
                socket,
                actorSocketAccessCodes['session-access-expired'],
                'session-access-expired',
              ),
            ),
          ),
        );
    },
  });

  const open = Effect.fn('ServiceActorVersionRepo.openSocket')(function* (
    request: Request,
  ) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 426 });
    }
    const decoded = decodeAdmission(
      request.headers.get('x-zerospin-admission'),
    );
    if (decoded._tag === 'None' || decoded.value.kind !== 'serviceActor') {
      return new Response(null, { status: 403 });
    }
    const admission = decoded.value;
    const lock = admission.serviceSessionLock;
    if (
      admission.serviceName !== key.serviceName ||
      admission.serviceVersion !== key.serviceVersion ||
      lock.serviceName !== key.serviceName ||
      lock.serviceVersion !== key.serviceVersion ||
      lock.actorName !== key.actorName ||
      lock.actorVersion !== key.actorVersion ||
      !isEqual(admission.claims.identity, key.identity) ||
      !matchesProjection(admission.projection, key.identity)
    ) {
      return new Response(null, { status: 403 });
    }
    const { 0: client, 1: socket } = new WebSocketPair();
    const result = yield* encodeRpcOutcome(
      withReleaseUse(
        'openServiceSocket',
        Effect.gen(function* () {
          yield* requireServiceAccess({ ...key, claims: admission.claims });
          yield* Effect.promise(props.activate);
          yield* recovery.commitWithRecovery(
            requireUnexpired(admission.claims).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  const state: IAttachment = {
                    generation: crypto.randomUUID(),
                    readiness: 'initializing',
                    nodeId: null,
                    notified: null,
                  };
                  kv.put(attachmentPrefix + state.generation, admission);
                  ctx.acceptWebSocket(socket);
                  socket.serializeAttachment(state);
                  send(socket, { type: 'initializing' });
                }),
              ),
            ),
          );
          yield* props.startEnrollment();
        }),
      ),
    );
    if (result._tag === 'Failure') {
      const reason: string = sessionFailureCode(result.failure);
      const code = isActorSocketAccessReason(reason)
        ? actorSocketAccessCodes[reason]
        : 1011;
      if (attachment(socket)) {
        yield* recovery.commitWithRecovery(
          Effect.sync(() => close(socket, code, reason)),
        );
      } else {
        socket.accept();
        socket.close(code, reason);
      }
    } else {
      // A ready Actor can finish this handshake even if the background wake is delayed.
      yield* refresh(socket);
    }
    return new Response(null, { status: 101, webSocket: client });
  });

  function receive(socket: WebSocket, data: string | ArrayBuffer) {
    const decoded = decodeMessage(data);
    return withSocket(socket, (state, admission) =>
      Effect.gen(function* () {
        if (decoded._tag === 'None' || state.readiness !== 'ready') {
          return yield* makeZerospinError('connection-state-invalid');
        }
        yield* authorize(socket, state, admission);
        const message = decoded.value;
        if (message.type === 'resume') {
          const { nodeId } = message;
          if (
            (admission.nodeId !== null && admission.nodeId !== nodeId) ||
            (state.nodeId !== null && state.nodeId !== nodeId)
          ) {
            return yield* makeZerospinError('node-identity-mismatch');
          }
          const registered = yield* verifyServiceNode({
            ...key,
            nodeId,
            claims: admission.claims,
            sessionName: admission.serviceSessionLock.sessionName,
          });
          if (!registered && env.ZEROSPIN_LOCAL_DEVELOPMENT === 'true') {
            return yield* makeZerospinError('node-producer-not-registered');
          }
          yield* authorize(socket, state, admission);
          notify(socket, { ...state, nodeId });
          return;
        }
        if (state.nodeId === null) {
          return yield* makeZerospinError('connection-state-invalid');
        }

        const { nodeId } = state;
        switch (message.type) {
          case 'readResourceChanges':
            yield* reply(
              socket,
              state,
              admission,
              props.readResourceChanges({
                claims: admission.claims,
                serviceSessionLock: admission.serviceSessionLock,
                request: message.request,
              }),
              page => ({ type: 'resourcePage', page }),
              failure => ({ type: 'recovery-failed', failure }),
            );
            return;
          case 'readPushResolutions':
            yield* reply(
              socket,
              state,
              admission,
              Effect.gen(function* () {
                const chain = yield* getLocalServiceVersionChain({ key });
                return yield* Effect.promise(() =>
                  chain.readPushResolutions({
                    systemId: key.systemId,
                    claims: admission.claims,
                    serviceSessionLock: admission.serviceSessionLock,
                    nodeId,
                    afterPushIndex: message.afterPushIndex,
                    through: message.through,
                  }),
                ).pipe(Effect.flatMap(readRpcEnvelope));
              }),
              page => ({ type: 'pushResolutions', page }),
              failure => ({ type: 'recovery-failed', failure }),
            );
            return;
          case 'pushServiceCommand': {
            const { command } = message;
            yield* reply(
              socket,
              state,
              admission,
              admitPush(key, admission, nodeId, command),
              admission => ({
                type: 'serviceCommandAdmission',
                pushIndex: command.pushIndex,
                admission,
              }),
              failure => ({
                type: 'serviceCommandAdmissionFailed',
                pushIndex: command.pushIndex,
                failure,
              }),
            );
            return;
          }
          default:
            return yield* makeZerospinError('connection-state-invalid');
        }
      }),
    );
  }

  function reply<A, E>(
    socket: WebSocket,
    state: IAttachment,
    admission: IAdmission,
    operation: Effect.Effect<A, E>,
    success: (value: A) => IServiceSocketServerMessage,
    failed: (
      failure: typeof PublicFailureSchema.Type,
    ) => IServiceSocketServerMessage,
  ) {
    return Effect.gen(function* () {
      const result = yield* encodeRpcOutcome(operation);
      if (result._tag === 'Success') {
        yield* authorize(socket, state, admission);
        send(socket, success(result.success));
        return;
      }
      const failure = Schema.decodeUnknownSync(PublicFailureSchema)(
        result.failure,
      );
      const reason = sessionFailureCode(failure);
      if (isActorSocketAccessReason(reason)) {
        return yield* makeZerospinError(reason);
      }
      yield* authorize(socket, state, admission);
      send(socket, failed(failure));
    });
  }

  function discardDetachedAdmissions() {
    const retained = new Set(
      ctx.getWebSockets().map(socket => attachment(socket)?.generation),
    );
    for (const [storageKey] of kv.list({ prefix: attachmentPrefix })) {
      if (!retained.has(storageKey.slice(attachmentPrefix.length))) {
        kv.delete(storageKey);
      }
    }
  }

  return {
    active,
    wake,
    discardDetachedAdmissions,
    fetch: (request: Request) => runWorkerPromise(open(request)),
    message: async (socket: WebSocket, data: string | ArrayBuffer) => {
      await props.activate();
      await runWorkerPromise(receive(socket, data));
    },
    close: async (socket: WebSocket, code: number, reason: string) => {
      await props.activate();
      await runWorkerPromise(
        recovery.commitWithRecovery(
          Effect.sync(() => close(socket, code, reason)),
        ),
      );
    },
  };
}

const admitPush = Effect.fn('ServiceActorVersionRepo.admitPush')(function* (
  key: IServiceActorVersionKey,
  admission: IAdmission,
  nodeId: string,
  command: typeof ServiceNodePushSchema.Type,
) {
  const lock = admission.serviceSessionLock;
  if (
    command.nodeId !== nodeId ||
    command.actorName !== key.actorName ||
    command.actorVersion !== key.actorVersion ||
    command.sessionName !== lock.sessionName ||
    !isEqual(command.claims.identity, key.identity) ||
    command.serviceName !== key.serviceName ||
    command.serviceVersion !== key.serviceVersion ||
    !Object.hasOwn(lock.contracts, command.commandName) ||
    lock.contracts[command.commandName]?.version !== command.contractVersion
  ) {
    return yield* makeZerospinError('service-command-capability-mismatch');
  }
  const chain = yield* getServiceChain({ key });
  const acknowledgements = yield* Effect.promise(() =>
    chain.admitFromServiceNode({
      commands: [{ ...command, claims: admission.claims }],
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const [acknowledgement] = acknowledgements;
  if (acknowledgements.length !== 1 || acknowledgement === undefined) {
    return yield* makeZerospinError('node-admission-reply-mismatch');
  }
  return acknowledgement;
});
