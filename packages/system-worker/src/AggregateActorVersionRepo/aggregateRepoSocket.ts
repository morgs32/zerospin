import { requireUnexpired } from '@zerospin/core/actor/authorizeActor';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import type {
  IAggregateCheckpoint,
  IAggregateResourcePage,
  IAggregateResourceRange,
  IAggregateResourceRequest,
} from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import {
  AggregateRepoSocketClientMessageSchema,
  AggregateSocketServerMessageSchema,
  type IAggregateSocketServerMessage,
} from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import {
  actorSocketAccessCodes,
  isActorSocketAccessReason,
} from '@zerospin/core/Node/ActorSocketReadinessSchema';
import type { System } from '@zerospin/core/system/System';
import { encodeRpcOutcome } from '@zerospin/core/utils/encodeRpcOutcome';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, type IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual, mapValues } from 'es-toolkit';

import type { IAggregateActorVersionKey } from '../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { getAggregateChain } from '../AggregateChain/getAggregateChain.js';
import {
  registerSessionNode,
  requireSessionAccess,
} from '../AggregateChain/requireSessionAccess.js';
import { admitPush } from '../AggregateSessionApi/admitPush.js';
import { resolveAggregatePushes } from '../AggregateVersionChain/resolveAggregatePushes.js';
import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getLocalAggregateVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import type { IAggregateActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';
import type { IActorInitializationStatus } from '../projection/makeActorEnrollment.js';
import { AggregateChains } from '../repoServices/AggregateChains.js';
import { makeWorkerRpcEnvelope } from '../runWorkerInvocation/runWorkerInvocation.js';
import { sessionFailureCode } from '../sessionFailure.js';
import type { makePinnedReads } from '../SystemRepo/releaseUse/makePinnedReads.js';
import {
  readServingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import {
  aggregateResourceView,
  resolveResourceAdmission,
} from './readResourceChanges.js';

type ITail = { checkpoint: IAggregateCheckpoint; outcomeIndex: number };
type IAttachment = {
  generation: string;
  nodeId: string | null;
  tail: ITail | null;
  readiness: 'initializing' | 'ready' | 'failed';
};

const attachmentKey = 'aggregate-session/';
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(AggregateRepoSocketClientMessageSchema),
  { onExcessProperty: 'error' },
);
const encode = Schema.encodeSync(
  Schema.fromJsonString(AggregateSocketServerMessageSchema),
);

/** The hibernating socket carries a cursor, and its generation owns the verified admission. */
export function aggregateRepoSocket(props: {
  ctx: DurableObjectState;
  key: IAggregateActorVersionKey;
  activate: () => Promise<void>;
  head: () => IAggregateCheckpoint | null;
  status: () => IActorInitializationStatus;
  recovery: IRecoveryRegistry<System>;
  pinnedReads: Pick<ReturnType<typeof makePinnedReads>, 'run'>;
  alarms: Pick<IRepoAlarms<System>, 'attach'>;
  readResources: (
    admission: IAggregateActorSessionAdmission,
    request: IAggregateResourceRequest,
  ) => Promise<IRpcEnvelope<IAggregateResourcePage, IZerospinErrorJson>>;
}) {
  const { ctx, key, head, recovery } = props;
  const { kv } = ctx.storage;
  const locks = new WeakMap<WebSocket, Semaphore.Semaphore>();
  const publishing = new WeakSet<WebSocket>();
  const refreshing = new WeakSet<WebSocket>();
  const expiring = new WeakSet<WebSocket>();
  const attached = (socket: WebSocket): IAttachment | null =>
    socket.deserializeAttachment();
  const admissionFor = (state: IAttachment) =>
    kv.get<IAggregateActorSessionAdmission>(attachmentKey + state.generation);
  const active = () =>
    ctx
      .getWebSockets()
      .some(
        socket =>
          socket.readyState === WebSocket.OPEN && attached(socket) !== null,
      );
  const send = (socket: WebSocket, message: IAggregateSocketServerMessage) =>
    socket.send(encode(message));

  function close(socket: WebSocket, code: number, reason: string) {
    const state = attached(socket);
    socket.serializeAttachment(null);
    if (state) kv.delete(attachmentKey + state.generation);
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
    'AggregateActorVersionRepo.requireCurrentSocket',
  )(function* (
    socket: WebSocket,
    state: IAttachment,
    admission: IAggregateActorSessionAdmission,
  ) {
    yield* requireUnexpired(admission.claims);
    const current = attached(socket);
    if (
      socket.readyState !== WebSocket.OPEN ||
      current?.generation !== state.generation ||
      current.nodeId !== state.nodeId ||
      admissionFor(state) === undefined
    ) {
      return yield* makeZerospinError('session-socket-replaced');
    }
    const serving = readServingSystemSpec();
    const aggregate = serving?.aggregates[key.aggregateName];
    if (
      serving &&
      aggregate?.releases[key.aggregateVersion]?.actors[key.actorName] !==
        key.actorVersion
    ) {
      return yield* makeZerospinError('session-access-revoked');
    }
  });

  const authorize = Effect.fn('AggregateActorVersionRepo.authorizeSocket')(
    function* (
      socket: WebSocket,
      state: IAttachment,
      admission: IAggregateActorSessionAdmission,
    ) {
      yield* requireCurrent(socket, state, admission);
      yield* requireSessionAccess({ ...key, claims: admission.claims });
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
    });
  }

  function withSocket(
    socket: WebSocket,
    operation: (
      state: IAttachment,
      admission: IAggregateActorSessionAdmission,
    ) => Effect.Effect<void, unknown>,
  ) {
    return Effect.gen(function* () {
      const state = attached(socket);
      const admission = state && admissionFor(state);
      if (!state || !admission || socket.readyState !== WebSocket.OPEN) return;
      const result = yield* encodeRpcOutcome(
        withReleaseUse('aggregateSocket', operation(state, admission)),
      );
      if (
        result._tag === 'Success' ||
        attached(socket)?.generation !== state.generation
      ) {
        return;
      }
      const code: string = sessionFailureCode(result.failure);
      if (code === 'session-socket-replaced') return;
      if (code === 'actor-initializing') {
        send(socket, { type: 'initializing' });
        return;
      }
      if (isActorSocketAccessReason(code)) {
        yield* recovery.commitWithRecovery(
          Effect.sync(() => close(socket, actorSocketAccessCodes[code], code)),
        );
        return;
      }
      if (
        code.startsWith('projection-checkpoint-') ||
        code === 'projection-resource-view-mismatch'
      ) {
        send(socket, { type: 'recovery-required' });
        return;
      }
      send(socket, {
        type: 'state-required',
        reason:
          code === 'node-identity-mismatch' ||
          code === 'node-producer-not-registered'
            ? code
            : 'server-failure',
      });
      yield* recovery.commitWithRecovery(
        Effect.sync(() => close(socket, 1011, code)),
      );
    }).pipe(lockFor(socket).withPermits(1));
  }

  const refresh = (socket: WebSocket) =>
    withSocket(socket, (state, admission) =>
      Effect.gen(function* () {
        if (!needsRefresh(socket)) return;
        const status = props.status();
        yield* authorize(socket, state, admission);
        if (status.status !== state.readiness) {
          send(
            socket,
            status.status === 'failed'
              ? { type: 'initialization-failed', code: status.code }
              : { type: status.status },
          );
          socket.serializeAttachment({ ...state, readiness: status.status });
        }
        if (
          state.tail &&
          !publishing.has(socket) &&
          !isEqual(head(), state.tail.checkpoint)
        ) {
          send(socket, { type: 'recovery-required' });
          socket.serializeAttachment({
            ...state,
            tail: null,
            readiness: status.status,
          });
        }
      }),
    );

  function needsRefresh(socket: WebSocket) {
    const state = attached(socket);
    if (!state || socket.readyState !== WebSocket.OPEN) return false;
    return (
      state.readiness !== props.status().status ||
      (state.tail !== null && !isEqual(head(), state.tail.checkpoint))
    );
  }

  function expiresAt(socket: WebSocket) {
    const state = attached(socket);
    if (!state || socket.readyState !== WebSocket.OPEN) return Infinity;
    return admissionFor(state)?.claims.expiresAt ?? Infinity;
  }

  // An unacknowledged local send leaves a durable head/attachment mismatch.
  // Keep the alarm pending even while this instance is trying the live send.
  recovery.registerDrain(
    'recoverAggregateSocketDelivery',
    () => ctx.getWebSockets().some(needsRefresh),
    () => {
      for (const socket of ctx.getWebSockets()) {
        if (
          publishing.has(socket) ||
          refreshing.has(socket) ||
          !needsRefresh(socket)
        ) {
          continue;
        }
        refreshing.add(socket);
        recovery.start(
          refresh(socket).pipe(
            Effect.ensuring(Effect.sync(() => refreshing.delete(socket))),
          ),
        );
      }
    },
  );
  props.alarms.attach({
    readNextWakeAt() {
      let next = Infinity;
      for (const socket of ctx.getWebSockets()) {
        if (!expiring.has(socket)) next = Math.min(next, expiresAt(socket));
      }
      return next === Infinity ? null : next;
    },
    background() {
      const closeExpired: (() => void)[] = [];
      for (const socket of ctx.getWebSockets()) {
        if (expiresAt(socket) > Date.now() || expiring.has(socket)) continue;
        closeExpired.push(() => {
          expiring.add(socket);
          // Expiry invalidates the attachment even if an old access read is still awaiting a reply.
          recovery.start(
            recovery
              .commitWithRecovery(
                Effect.sync(() => {
                  close(
                    socket,
                    actorSocketAccessCodes['session-access-expired'],
                    'session-access-expired',
                  );
                }),
              )
              .pipe(
                Effect.ensuring(Effect.sync(() => expiring.delete(socket))),
              ),
          );
        });
      }
      return closeExpired;
    },
  });

  const fetch = Effect.fn('AggregateActorVersionRepo.openSocket')(function* (
    request: Request,
  ) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 426 });
    }
    const raw = request.headers.get('x-zerospin-admission');
    const parsed = yield* Effect.result(
      Effect.try((): unknown => JSON.parse(raw ?? 'null')),
    );
    if (parsed._tag === 'Failure') return new Response(null, { status: 403 });
    const resolved = yield* Effect.result(
      resolveResourceAdmission({ key, admission: parsed.success }),
    );
    if (resolved._tag === 'Failure') return new Response(null, { status: 403 });
    const { admission } = resolved.success;
    const { 0: client, 1: socket } = new WebSocketPair();
    const access = yield* Effect.result(
      withReleaseUse(
        'openAggregateSocket',
        Effect.gen(function* () {
          yield* requireSessionAccess({ ...key, claims: admission.claims });
          yield* Effect.promise(props.activate);
          const state: IAttachment = {
            generation: crypto.randomUUID(),
            nodeId: null,
            tail: null,
            readiness: 'initializing',
          };
          yield* recovery.commitWithRecovery(
            requireUnexpired(admission.claims).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  kv.put(attachmentKey + state.generation, admission);
                  ctx.acceptWebSocket(socket);
                  socket.serializeAttachment(state);
                  send(socket, { type: 'initializing' });
                }),
              ),
            ),
          );
        }),
      ),
    );
    if (access._tag === 'Failure') {
      const reason = sessionFailureCode(access.failure);
      socket.accept();
      socket.close(
        isActorSocketAccessReason(reason)
          ? actorSocketAccessCodes[reason]
          : 1011,
        reason,
      );
    }
    return new Response(null, { status: 101, webSocket: client });
  });

  function receiveMessage(socket: WebSocket, data: string | ArrayBuffer) {
    const decoded =
      typeof data === 'string' ? decode(data) : ({ _tag: 'None' } as const);
    return withSocket(socket, (state, admission) =>
      Effect.gen(function* () {
        if (decoded._tag === 'None') {
          send(socket, {
            type: 'state-required',
            reason: 'connection-state-invalid',
          });
          return;
        }
        const message = decoded.value;
        const { aggregateSessionLock, claims } = admission;
        yield* authorize(socket, state, admission);
        if (message.type === 'resume') {
          if (
            (admission.nodeId !== null &&
              admission.nodeId !== message.nodeId) ||
            (state.nodeId !== null && state.nodeId !== message.nodeId)
          ) {
            return yield* makeZerospinError('node-identity-mismatch');
          }
          const registered = yield* registerSessionNode({
            session: {
              ...key,
              claims,
              sessionName: aggregateSessionLock.sessionName,
            },
            node: { nodeId: message.nodeId, create: false },
          }).pipe(
            Effect.provideService(AggregateChains, {
              getRepo: getAggregateChain,
            }),
            Effect.catchIf(
              error => error.code === 'node-admission-identity-mismatch',
              () => makeZerospinError('node-identity-mismatch'),
            ),
          );
          if (!registered) {
            return yield* makeZerospinError('node-producer-not-registered');
          }
          yield* authorize(socket, state, admission);
          socket.serializeAttachment({
            ...state,
            nodeId: message.nodeId,
            tail: null,
          });
          return;
        }
        const { nodeId } = state;
        if (nodeId === null) {
          return yield* makeZerospinError('node-producer-not-registered');
        }
        if (props.status().status !== 'ready') {
          return yield* makeZerospinError('actor-initializing');
        }
        switch (message.type) {
          case 'readResourceChanges': {
            const page = yield* Effect.promise(() =>
              props.readResources(admission, message.request),
            ).pipe(Effect.flatMap(readRpcEnvelope));
            yield* authorize(socket, state, admission);
            send(socket, { type: 'resourcePage', page });
            return;
          }
          case 'readPushResolutions': {
            const chain = yield* getLocalAggregateVersionChain({ key });
            const page = yield* Effect.promise(() =>
              chain.readPushResolutions({
                systemId: key.systemId,
                claims,
                aggregateSessionLock,
                nodeId,
                afterPushIndex: message.afterPushIndex,
                through: message.through,
              }),
            ).pipe(Effect.flatMap(readRpcEnvelope));
            yield* authorize(socket, state, admission);
            send(socket, { type: 'pushResolutions', ...page });
            return;
          }
          case 'follow': {
            const { checkpoint, view, outcomeIndex } = message;
            if (
              view !==
                aggregateCheckpointView(
                  aggregateResourceView(key, admission),
                  checkpoint,
                ) ||
              !isEqual(head(), checkpoint)
            ) {
              send(socket, { type: 'recovery-required' });
              socket.serializeAttachment({ ...state, tail: null });
              return;
            }
            send(socket, { type: 'following' });
            socket.serializeAttachment({
              ...state,
              tail: { checkpoint, outcomeIndex },
            });
            return;
          }
          case 'pushAggregateCommand': {
            const result = yield* encodeRpcOutcome(
              admitPush({
                key,
                state: {
                  claims,
                  nodeId,
                  sessionName: aggregateSessionLock.sessionName,
                  issuedNodeId: admission.nodeId,
                },
                lock: {
                  contractVersions: mapValues(
                    aggregateSessionLock.contracts,
                    contract => contract.version,
                  ),
                },
                command: message.command,
              }),
            );
            yield* authorize(socket, state, admission);
            const { pushIndex } = message.command;
            send(
              socket,
              result._tag === 'Success'
                ? {
                    type: 'aggregateCommandAdmission',
                    pushIndex,
                    admission: result.success,
                  }
                : {
                    type: 'aggregateCommandAdmissionFailed',
                    pushIndex,
                    failure: result.failure,
                  },
            );
            return;
          }
          // no default
        }
      }),
    );
  }

  function publish(
    range: IAggregateResourceRange,
    rows: readonly IEvaluatedAggregateCommand[],
  ) {
    for (const socket of ctx.getWebSockets()) {
      if (publishing.has(socket) || !attached(socket)?.tail) continue;
      publishing.add(socket);
      const deliver = withSocket(socket, (state, admission) =>
        Effect.gen(function* () {
          if (!state.tail || !state.nodeId) return;
          const { outcomeIndex, checkpoint } = state.tail;
          const { aggregateSessionLock, claims } = admission;
          yield* authorize(socket, state, admission);
          if (!isEqual(checkpoint, range.from)) return;
          const results = yield* Effect.result(
            resolveAggregatePushes({
              key,
              request: {
                systemId: key.systemId,
                aggregateSessionLock,
                claims,
                nodeId: state.nodeId,
                afterPushIndex: outcomeIndex,
                through: range.through.aggregateIndex,
              },
              commands: rows.filter(
                row => row.aggregateIndex > range.from.aggregateIndex,
              ),
            }),
          );
          if (results._tag === 'Failure') {
            send(socket, { type: 'recovery-required' });
            socket.serializeAttachment({ ...state, tail: null });
            return;
          }
          const resolutions = results.success;
          const { models } = aggregateSessionLock;
          const delta = {
            upserted: range.delta.upserted.filter(row =>
              Object.hasOwn(models, row.modelName),
            ),
            deleted: range.delta.deleted.filter(row =>
              Object.hasOwn(models, row.modelName),
            ),
          };
          const view = aggregateCheckpointView(
            aggregateResourceView(key, admission),
            range.through,
          );
          send(socket, {
            type: 'livePatch',
            ...range,
            view,
            delta,
            resolutions,
          });
          socket.serializeAttachment({
            ...state,
            tail: {
              checkpoint: range.through,
              outcomeIndex: resolutions.at(-1)?.pushIndex ?? outcomeIndex,
            },
          });
        }),
      ).pipe(
        Effect.ensuring(Effect.sync(() => publishing.delete(socket))),
        Effect.exit,
        Effect.andThen(() =>
          needsRefresh(socket)
            ? refresh(socket).pipe(Effect.exit, Effect.asVoid)
            : Effect.void,
        ),
      );
      ctx.waitUntil(runWorkerPromise(deliver));
    }
  }

  function discardDetachedAdmissions() {
    const retained = new Set(
      ctx.getWebSockets().map(socket => attached(socket)?.generation),
    );
    for (const [storageKey] of kv.list({ prefix: attachmentKey })) {
      if (!retained.has(storageKey.slice(attachmentKey.length))) {
        kv.delete(storageKey);
      }
    }
  }

  return {
    active,
    discardDetachedAdmissions,
    publish,
    fetch: (request: Request) => runWorkerPromise(fetch(request)),
    message: async (socket: WebSocket, data: string | ArrayBuffer) => {
      await props.activate();
      await runWorkerPromise(receiveMessage(socket, data));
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
