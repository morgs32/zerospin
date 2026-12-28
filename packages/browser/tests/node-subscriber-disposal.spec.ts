import { describe, expect, it } from '@effect/vitest';
import { makeAggregateSharedWorkerRoutingKey } from '@zerospin/browser/AggregateNode/aggregateNodeRequest';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import type { makeAggregateWorkerRuntime } from '@zerospin/browser/AggregateNode/makeAggregateWorkerRuntime';
import type { resolveAggregateNode } from '@zerospin/browser/AggregateNode/resolveAggregateNode';
import { subscribe as subscribeAggregate } from '@zerospin/browser/AggregateNode/subscribe/subscribe';
import type { IAggregateNodeResolution } from '@zerospin/browser/AggregateNode/verifiedAggregateAdmission';
import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import {
  makeBrowserSessionSubscription,
  type IBrowserNodeSink,
} from '@zerospin/browser/Node/makeBrowserSessionSubscription';
import { makeNodeCommandInterests } from '@zerospin/browser/Node/makeNodeCommandInterests';
import type { makeWorkerConnections } from '@zerospin/browser/Node/makeWorkerConnections';
import { subscribe as subscribeService } from '@zerospin/browser/ServiceNode/subscribe/subscribe';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { makeNodeSubscriptions } from '@zerospin/core/Node/makeNodeSubscriptions';
import type {
  IAggregateNodeStream,
  INodeDelivery,
  INodeStream,
  INodeSubscriber,
  IServiceNodeDelivery,
  IServiceNodeStream,
} from '@zerospin/core/Node/types';
import type {
  IServiceNodeSnapshot,
  IServiceNodeState,
} from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { RpcStub } from 'capnweb';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { vi } from 'vitest';

/** Own RPC capability disposal and deterministic callback barriers. */
function makeSink<STREAM extends INodeStream = IServiceNodeStream>() {
  const viewResult = vi.fn<() => void | 'gap'>();
  const delivered: INodeDelivery<STREAM>[] = [];
  const states: IServiceNodeState[] = [];
  const releases = new Set<ReturnType<typeof Promise.withResolvers<void>>>();
  let held:
    | {
        entered: ReturnType<typeof Promise.withResolvers<void>>;
        release: ReturnType<typeof Promise.withResolvers<void>>;
      }
    | undefined;
  let resets = 0;
  const failed = Promise.withResolvers<void>();
  const sink = new RpcStub<
    IBrowserNodeSink<STREAM> & {
      state(state: IServiceNodeState): Promise<void>;
    }
  >({
    async view(snapshot: INodeDelivery<STREAM>) {
      const barrier = held;
      held = undefined;
      if (barrier !== undefined) {
        barrier.entered.resolve();
        await barrier.release.promise;
      }
      delivered.push(snapshot);
      return viewResult();
    },

    async state(state: IServiceNodeState) {
      states.push(state);
    },

    async failed() {
      failed.resolve();
    },

    async reset() {
      resets += 1;
    },
  });
  return {
    sink,
    viewResult,
    delivered,
    states,
    failed: failed.promise,
    resetCount: () => resets,
    holdNext() {
      const barrier = {
        entered: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>(),
      };
      releases.add(barrier.release);
      held = barrier;
      return barrier;
    },
    close() {
      for (const release of releases) {
        release.resolve();
      }
      sink[Symbol.dispose]();
    },
  };
}

const state = {
  localAvailability: 'available' as const,
  authentication: 'remembered',
  synchronization: 'offline',
  blockedWork: false,
  admissionRejection: null,
  failure: null,
};

const identity = {
  apiUrl: 'https://subscription.example',
  publishableKey: 'pub_subscription',
  systemName: 'subscription',
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'member',
  definitionHash: 'subscription',
};
const metadata = {
  nodeId: 'node_owned',
  sessionKey: 'subscription',
  dispositionChainHash: '1'.repeat(64),
  admittedThroughPushIndex: 1,
  pushPaused: false,
};
const serviceSnapshot: IServiceNodeSnapshot = {
  identity: {
    ...identity,
    serviceName: 'account',
    serviceVersion: 1,
    claims: {},
  },
  state,
  metadata: { ...metadata, serviceIndex: 1 },
  nodeIndex: 2,
  pushIndex: 1,
  outcomeIndex: 1,
  resources: [],
  commandCoverage: [],
};

describe('Node delivery through the browser subscription', () => {
  // 1. Reset behind a held view. 2. Replace the subscription before a second held view completes.
  it.effect(
    'fences late gap reports across reset and replacement of a browser subscription',
    () =>
      Effect.promise(async () => {
        let snapshot = serviceSnapshot;
        const subscriptions = makeNodeSubscriptions<IServiceNodeStream>({
          gate: { run: work => work(), drain: async () => {} },
          capture: async () => snapshot,
        });
        const subscription = makeBrowserSessionSubscription();
        const old = makeSink();
        const replacement = makeSink();
        const deliveries: IServiceNodeDelivery[] = [];
        const resetGapReported = Promise.withResolvers<void>();
        const detachedGapReported = Promise.withResolvers<void>();
        const attach = (recipient: typeof old) =>
          subscription.subscribe(
            'sesn_owned' as const,
            () => recipient.sink.dup(),
            async (sessionId, retained) => {
              return subscriptions.subscribe({
                sessionId,
                requests: () => [],
                reset: async options => retained.reset(options),
                view: async delivery => {
                  deliveries.push(delivery);
                  await retained.view(delivery);
                  if (recipient === old && delivery._tag === 'Delta') {
                    if (delivery.generation === 0) resetGapReported.resolve();
                    else detachedGapReported.resolve();
                    return 'gap';
                  }
                  return;
                },
              });
            },
          );
        const advance = () => {
          const afterNodeIndex = snapshot.nodeIndex;
          snapshot = { ...snapshot, nodeIndex: afterNodeIndex + 1 };
          subscriptions.publish({
            identity: snapshot.identity,
            metadata: snapshot.metadata,
            state: snapshot.state,
            afterNodeIndex,
            nodeIndex: snapshot.nodeIndex,
            pushIndex: snapshot.pushIndex,
            outcomeIndex: snapshot.outcomeIndex,
            delta: { upserted: [], deleted: [] },
            evidence: [],
          });
        };
        try {
          // 1 — Reset must discard the queued delta before the next generation starts.
          await attach(old);
          const beforeReset = old.holdNext();
          advance();
          await beforeReset.entered.promise;
          advance();
          const resume = await subscriptions.prepareReset();
          resume();
          await subscriptions.drainLocalTasks();
          expect(old.resetCount()).toBe(1);
          expect(deliveries).toMatchObject([
            { _tag: 'Snapshot', generation: 0, nodeIndex: 2 },
            { _tag: 'Delta', generation: 0, afterNodeIndex: 2, nodeIndex: 3 },
            { _tag: 'Snapshot', generation: 1, nodeIndex: 4 },
          ]);

          beforeReset.release.resolve();
          await resetGapReported.promise;

          // 2 — The old gap must leave the next delta based on generation 1's snapshot.
          const beforeDetach = old.holdNext();
          advance();
          await beforeDetach.entered.promise;
          expect(deliveries.slice(3)).toMatchObject([
            { _tag: 'Delta', generation: 1, afterNodeIndex: 4, nodeIndex: 5 },
          ]);
          await attach(replacement);
          beforeDetach.release.resolve();
          await detachedGapReported.promise;
          advance();
          await subscriptions.drainLocalTasks();
          expect(deliveries.slice(4)).toMatchObject([
            { _tag: 'Snapshot', generation: 0, nodeIndex: 5 },
            { _tag: 'Delta', generation: 0, afterNodeIndex: 5, nodeIndex: 6 },
          ]);
          expect(replacement.delivered).toEqual(deliveries.slice(4));

          // A terminal capture failure after readiness must reach the current sink.
          snapshot = {
            ...snapshot,
            commandCoverage: [
              {
                sessionId: 'sesn_unrequested',
                sessionIndex: 1,
                commandName: 'record',
                nodeId: null,
                nodeIndex: null,
                pushIndex: null,
                resolution: null,
              },
            ],
          };
          subscriptions.resnapshot();
          await replacement.failed;
          expect(replacement.delivered).toHaveLength(2);
        } finally {
          subscription.dispose();
          old.close();
          replacement.close();
          subscriptions.cancel();
          await subscriptions.drainLocalTasks();
        }
      }),
  );
});

function makeBinding<STREAM extends INodeStream>() {
  return Effect.gen(function* () {
    const recipient = makeSink<STREAM>();
    const subscription = makeBrowserSessionSubscription();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        subscription.dispose();
        recipient.close();
      }),
    );
    const callbacks: INodeSubscriber<STREAM>[] = [];
    const notifications: ((state: IServiceNodeState) => Promise<void>)[] = [];
    const attachment = { current: true, detached: false };
    const unsubscribe = vi.fn();
    const props = {
      node: {
        async subscribe(subscriber: INodeSubscriber<STREAM>) {
          callbacks.push(subscriber);
          return {
            detach: () => unsubscribe(subscriber),
            closed: new Promise<never>(() => {}),
          };
        },
      },
      interests: makeNodeCommandInterests<STREAM['command']>(),
      subscription,
      sink: recipient.sink,
      check: () => {},
      isCurrent: () => attachment.current,
      isDetached: () => attachment.detached,
      onReset: vi.fn(),
      registerSignOutNotification: (
        notify: (state: IServiceNodeState) => Promise<void>,
      ) => notifications.push(notify),
    };
    return {
      props,
      recipient,
      callbacks,
      notifications,
      attachment,
      unsubscribe,
    };
  });
}

describe('Browser subscription delivery fences', () => {
  const original = {
    id: null,
    nodeId: null,
    nodeIndex: null,
    pushIndex: null,
    sessionId: 'sesn_owned',
    sessionIndex: 1,
    kind: 'actor',
    commandName: 'record',
    contractVersion: 1,
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'member',
    claims: {},
    payload: '{}',
    stagingOutcome: {
      result: 1,
      completedAt: '2026-10-26T00:00:00.000Z',
    },
  } as const;
  const command: IServiceNodeCommand = { ...original, serviceName: 'account' };
  const request = {
    sessionId: command.sessionId,
    pendingCommands: [command],
  };
  const snapshot: IServiceNodeDelivery = {
    _tag: 'Snapshot',
    generation: 0,
    ...serviceSnapshot,
    commandCoverage: [
      {
        sessionId: command.sessionId,
        sessionIndex: command.sessionIndex,
        commandName: command.commandName,
        nodeId: 'node_owned',
        nodeIndex: 1,
        pushIndex: 1,
        resolution: {
          id: 'cmd_account_019e0010-1234-7800-8000-000000000001',
          commandName: command.commandName,
          serviceIndex: 1,
          failure: null,
        },
      },
    ],
  };

  const signedOut = {
    ...state,
    authentication: 'signed-out',
    blockedWork: true,
    nodeId: 'node_owned',
    nodeIndex: 2,
    pushIndex: 1,
    admittedThroughPushIndex: 1,
    outcomeIndex: 1,
    pushPaused: false,
  };

  it.effect(
    'Aggregate refuses a different Session and stops forwarding on detachment',
    () =>
      Effect.gen(function* () {
        const {
          props,
          recipient,
          callbacks,
          notifications,
          attachment,
          unsubscribe,
        } = yield* makeBinding<IAggregateNodeStream>();
        const pending: IAggregateNodeCommand = {
          ...original,
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId: 'account',
          claims: { aggregateId: 'account' },
        };
        yield* subscribeAggregate({
          ...props,
          request: { sessionId: pending.sessionId, pendingCommands: [pending] },
        });
        const refused = yield* Effect.exit(
          subscribeAggregate({
            ...props,
            request: {
              sessionId: 'sesn_other',
              pendingCommands: [{ ...pending, sessionId: 'sesn_other' }],
            },
          }),
        );
        if (Exit.isSuccess(refused)) {
          throw new Error('Aggregate switched Sessions');
        }
        expect(Cause.hasDies(refused.cause)).toBe(false);
        expect(Cause.squash(refused.cause)).toMatchObject({
          code: 'node-subscription-session-mismatch',
        });
        expect(callbacks).toHaveLength(1);
        expect(unsubscribe).not.toHaveBeenCalled();
        const active = callbacks[0]!;
        expect(active.sessionId).toBe(pending.sessionId);
        expect(active.requests()).toEqual([pending]);
        yield* Effect.promise(async () => {
          const delivery: INodeDelivery<IAggregateNodeStream> = {
            ...serviceSnapshot,
            _tag: 'Snapshot',
            generation: 1,
            identity: {
              ...identity,
              aggregateName: 'account',
              aggregateId: 'account',
              aggregateVersion: 1,
              claims: pending.claims,
            },
            metadata: {
              ...metadata,
              aggregateId: 'account',
              aggregateIndex: 1,
            },
            commandCoverage: [],
          };
          await active.reset!({ generation: 1, preservePending: true });
          await active.view(delivery);
          expect(recipient.delivered).toEqual([delivery]);
          expect(active.requests()).toEqual([pending]);
          attachment.current = false;
          await active.reset!({ generation: 2, preservePending: false });
          await notifications[0]!(signedOut);
          expect(recipient.states).toEqual([signedOut]);
          attachment.current = true;
          attachment.detached = true;
          await active.reset!({ generation: 3, preservePending: false });
          await active.view({ ...delivery, generation: 3 });
          expect(recipient.delivered).toEqual([delivery]);
          await notifications[0]!(signedOut);
          expect(recipient.states).toEqual([signedOut]);
          attachment.detached = false;
          props.subscription.dispose();
          expect(unsubscribe).toHaveBeenCalledExactlyOnceWith(active);
          await active.reset!({ generation: 4, preservePending: false });
          await notifications[0]!(signedOut);
          expect(recipient.states).toEqual([signedOut]);
          expect(recipient.resetCount()).toBe(1);
          expect(props.onReset).toHaveBeenCalledOnce();
          expect(active.requests()).toEqual([pending]);
        });
      }),
  );

  it.effect.each([
    {
      problem: 'a different Session',
      refusedRequest: {
        sessionId: 'sesn_other',
        pendingCommands: [{ ...command, sessionId: 'sesn_other' }],
      },
      code: 'node-subscription-session-mismatch',
    },
    {
      problem: 'a conflicting batch',
      refusedRequest: {
        ...request,
        pendingCommands: [
          { ...command, sessionIndex: 2 },
          { ...command, payload: 'conflicting' },
        ],
      },
      code: 'node-command-input-conflict',
    },
  ] as const)(
    'Service refuses $problem without changing interests or replacing the sink',
    ({ refusedRequest, code }) =>
      Effect.gen(function* () {
        const { props, callbacks, unsubscribe } =
          yield* makeBinding<IServiceNodeStream>();
        yield* subscribeService({ ...props, request });
        const refused = yield* Effect.exit(
          subscribeService({ ...props, request: refusedRequest }),
        );
        if (Exit.isSuccess(refused)) {
          throw new Error('Service replaced the sink');
        }
        expect(Cause.hasDies(refused.cause)).toBe(false);
        expect(Cause.squash(refused.cause)).toMatchObject({ code });
        expect(callbacks).toHaveLength(1);
        expect(unsubscribe).not.toHaveBeenCalled();
        expect(callbacks[0]!.requests()).toEqual([command]);
      }),
  );

  // 1. Replace a held sink. 2. Release its view and retire the replacement.
  it.effect(
    'replacing a Service sink in flight preserves interests and redirects sign-out until disposal',
    () =>
      Effect.gen(function* () {
        const {
          props,
          recipient,
          callbacks,
          notifications,
          attachment,
          unsubscribe,
        } = yield* makeBinding<IServiceNodeStream>();
        const replacement = makeSink();
        yield* Effect.addFinalizer(() => Effect.sync(replacement.close));
        yield* subscribeService({ ...props, request });
        // 1 — Keep the old delivery pending across replacement.
        const held = recipient.holdNext();
        const old = callbacks[0]!.view(snapshot);
        yield* Effect.promise(() => held.entered.promise);
        yield* subscribeService({ ...props, request, sink: replacement.sink });
        expect(unsubscribe).toHaveBeenCalledWith(callbacks[0]);
        const active = callbacks[1]!;
        yield* Effect.promise(async () => {
          // 2 — Only the replacement still owns notifications.
          held.release.resolve();
          await old;
          expect(active.requests()).toEqual([command]);
          attachment.current = false;
          await active.view(snapshot);
          for (const notify of notifications) await notify(signedOut);
          expect(recipient.states).toEqual([]);
          expect(replacement.states).toEqual([signedOut]);
          attachment.current = true;
          attachment.detached = true;
          await active.view(snapshot);
          await notifications[1]!(signedOut);
          expect(replacement.states).toEqual([signedOut]);
          attachment.detached = false;
          props.subscription.dispose();
          await notifications[1]!(signedOut);
          await active.view(snapshot);
          expect(replacement.states).toEqual([signedOut]);
          expect(replacement.delivered).toEqual([]);
          expect(active.requests()).toEqual([command]);
          expect(unsubscribe).toHaveBeenCalledWith(active);
        });
      }),
  );

  it.effect(
    'retains final coverage until a retry installs it after a gap',
    () =>
      Effect.gen(function* () {
        const { props, recipient, callbacks } =
          yield* makeBinding<IServiceNodeStream>();
        yield* subscribeService({ ...props, request });
        const active = callbacks[0]!;
        recipient.viewResult.mockReturnValueOnce('gap');
        yield* Effect.promise(async () => {
          expect(await active.view(snapshot)).toBe('gap');
          expect(active.requests()).toEqual([command]);
          await active.view(snapshot);
          expect(active.requests()).toEqual([]);
          expect(recipient.delivered).toEqual([snapshot, snapshot]);
        });
      }),
  );

  // 1. Reset across a held view. 2. Retry both generations.
  it.effect(
    'neither an in-flight nor a late pre-reset view consumes current interests',
    () =>
      Effect.gen(function* () {
        const { props, recipient, callbacks } =
          yield* makeBinding<IServiceNodeStream>();
        yield* subscribeService({ ...props, request });
        const active = callbacks[0]!;
        yield* Effect.promise(async () => {
          // 1 — The first view starts with the old interests.
          const held = recipient.holdNext();
          const previous = active.view(snapshot);
          await held.entered.promise;
          const reset = { generation: 1, preservePending: false };
          await active.reset!(reset);
          expect(active.requests()).toEqual([]);
          active.trackOwnCommand!(command);
          await active.reset!(reset);
          expect(recipient.resetCount()).toBe(1);
          expect(props.onReset).toHaveBeenCalledOnce();
          // 2 — The old view completes after the new command is tracked.
          held.release.resolve();
          await previous;
          expect(active.requests()).toEqual([command]);
          await active.view(snapshot);
          expect(active.requests()).toEqual([command]);
          const fresh = { ...snapshot, generation: 1 };
          await active.view(fresh);
          expect(active.requests()).toEqual([]);
          expect(recipient.delivered).toEqual([snapshot, fresh]);
        });
      }),
  );

  it.effect(
    'sends a private admission rejection only to its bound Session on state and snapshot delivery',
    () =>
      Effect.gen(function* () {
        const failure = {
          _tag: 'ZerospinError',
          code: 'service-grant-refused',
          message: 'Private grant details',
          status: null,
          extra: null,
        } as const;
        const blocked = {
          ...state,
          synchronization: 'blocked',
          blockedWork: true,
          admissionRejection: {
            sessionId: 'sesn_origin',
            sessionIndex: 1,
            commandName: 'record',
            failure,
          },
          failure,
        };
        const snapshot = { ...serviceSnapshot, state: blocked };
        const currentState = {
          ...blocked,
          nodeId: snapshot.metadata.nodeId,
          nodeIndex: 1,
          pushIndex: 1,
          admittedThroughPushIndex: 0,
          outcomeIndex: 0,
          pushPaused: false,
        };
        const subscriptions = makeNodeSubscriptions<IServiceNodeStream>({
          gate: { run: work => work(), drain: async () => {} },
          capture: async () => snapshot,
        });
        const notifications: ((state: IServiceNodeState) => Promise<void>)[] =
          [];
        const origin = makeSink();
        const observer = makeSink();
        for (const [sessionId, recipient] of [
          ['sesn_origin', origin],
          ['sesn_observer', observer],
        ] as const) {
          const subscription = makeBrowserSessionSubscription();
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              subscription.dispose();
              recipient.close();
            }),
          );
          yield* subscribeService({
            request: { sessionId },
            interests: makeNodeCommandInterests<IServiceNodeCommand>(),
            sink: recipient.sink,
            node: subscriptions,
            subscription,
            check: () => {},
            isCurrent: () => true,
            isDetached: () => false,
            onReset: () => {},
            registerSignOutNotification: notify => notifications.push(notify),
          });
        }
        yield* Effect.promise(() =>
          Promise.all(notifications.map(notify => notify(currentState))),
        );
        expect(origin.delivered[0]?.state).toEqual(blocked);
        expect(origin.states).toEqual([currentState]);
        expect(observer.delivered[0]?.state).toEqual({
          ...blocked,
          admissionBlocked: true,
          admissionRejection: null,
          failure: null,
        });
        expect(observer.states).toEqual([
          {
            ...currentState,
            admissionBlocked: true,
            admissionRejection: null,
            failure: null,
          },
        ]);
      }),
  );
});

// These shared cleanup checks do not exercise browser storage or native host APIs.
describe('Node storage owner cleanup', () => {
  it.effect(
    'retains a failed identity lease without blocking another identity',
    () =>
      Effect.promise(async () => {
        const rejected = makeZerospinError('node-storage-incomplete');
        const cleanupFailure = makeZerospinError('node-storage-close-failed');
        const entered = Promise.withResolvers<void>();
        const firstClosing = Promise.withResolvers<void>();
        const runtimeKeys: string[] = [];
        const namespaces: { close(): Promise<void> }[] = [];
        let createGroup:
          | Parameters<typeof makeWorkerConnections>[0]
          | undefined;
        vi.doMock('@zerospin/browser/Node/makeWorkerConnections', () => ({
          makeWorkerConnections: (
            factory: Parameters<typeof makeWorkerConnections>[0],
          ) => {
            createGroup = factory;
            return { close: async () => {} };
          },
        }));
        vi.doMock('@zerospin/browser/Node/makeNodeNamespaceLease', () => ({
          makeNodeNamespaceLease: () => {
            const namespace = {
              ready: Promise.resolve(),
              preventOpening: vi.fn(),
              close: vi.fn(async () => {}),
            };
            namespaces.push(namespace);
            return namespace;
          },
        }));
        vi.doMock(
          import('@zerospin/browser/connectedUser'),
          async importOriginal => ({
            ...(await importOriginal()),
            readConnectedUser: async () => ({ userId: 'member', revision: 1 }),
            subscribeConnectedUser: () => () => {},
          }),
        );
        vi.doMock(
          '@zerospin/browser/AggregateNode/aggregateSessionDiscovery',
          () => ({
            aggregateSessionDiscovery: {
              prepare: async () => ({ scope: 'test', producerGeneration: 0 }),
              reserve: async () => 0,
              check: async () => {},
            },
          }),
        );
        vi.doMock(
          '@zerospin/browser/AggregateNode/resolveAggregateNode',
          () => ({
            resolveAggregateNode: async (
              input: Parameters<typeof resolveAggregateNode>[0],
            ): Promise<IAggregateNodeResolution> => {
              if (input.boundClaims === undefined) {
                throw new Error('Claims required by this scenario');
              }
              return {
                request: input.request,
                definition: await makeAggregateNodeDefinition(
                  input.request,
                  input.boundClaims,
                  input.aggregateId,
                ),
                revision: input.revision,
                online: false,
              };
            },
          }),
        );
        vi.doMock(
          '@zerospin/browser/AggregateNode/makeAggregateWorkerRuntime',
          () => ({
            makeAggregateWorkerRuntime: (
              input: Parameters<typeof makeAggregateWorkerRuntime>[0],
            ) => {
              const index = runtimeKeys.push(input.sessionKey) - 1;
              return {
                attach: (
                  ...args: Parameters<
                    ReturnType<typeof makeAggregateWorkerRuntime>['attach']
                  >
                ) => {
                  if (index === 0) return Effect.fail(rejected);
                  const signal = args[3];
                  if (signal === undefined) {
                    throw new Error('Attachment cancellation required');
                  }
                  return Effect.callback<never, IAnyError>(resume => {
                    const abort = () =>
                      resume(
                        Effect.fail(makeZerospinError('node-tab-detached')),
                      );
                    signal.addEventListener('abort', abort, { once: true });
                    entered.resolve();
                    if (signal.aborted) abort();
                    return Effect.sync(() =>
                      signal.removeEventListener('abort', abort),
                    );
                  });
                },
                close: async () => {
                  if (index === 0) {
                    firstClosing.resolve();
                    throw cleanupFailure;
                  }
                },
              };
            },
          }),
        );
        let disposeApi = () => {};
        let closeGroup = async () => {};
        const provider = new RpcStub<
          () => Promise<IAggregateAuthenticationRequest>
        >(async () => ({
          aggregateId: 'account',
          credentials: { token: 'test' },
        }));
        try {
          const [{ makeAggregateSharedWorker }, { AggregateSharedWorkerApi }] =
            await Promise.all([
              import('@zerospin/browser/AggregateNode/makeAggregateSharedWorker'),
              import('@zerospin/browser/AggregateNode/AggregateSharedWorkerApi'),
            ]);
          const definition = makeAggregateSessionDefinition<ISystem>()({
            identity: makeIdentity({ memberId: primitives.text() }),
            systemName: 'cleanup',
            aggregateName: 'account',
            aggregateVersion: 1,
            actorName: 'member',
            actorVersion: 1,
            sessionName: 'member',
            models: {},
            contracts: {},
          });
          const request = {
            localAccountId: 'member',
            apiUrl: 'https://cleanup.invalid',
            publishableKey: 'pub_cleanup',
            systemName: definition.systemName,
            aggregateName: definition.aggregateName,
            aggregateVersion: definition.aggregateVersion,
            sessionName: definition.sessionName,
            lock: makeAggregateSessionLock(definition),
          };
          makeAggregateSharedWorker({
            execution: { sessionDefinition: definition },
            sqliteWasmUrl: '/unused.wasm',
            name: 'unused',
            routingKey: await makeAggregateSharedWorkerRoutingKey(
              request,
              'account',
            ),
          });
          if (createGroup === undefined) {
            throw new Error('Host connection group was not registered');
          }
          const group = createGroup();
          const api = group.createApi();
          if (!(api instanceof AggregateSharedWorkerApi)) {
            throw new Error('Aggregate host API required');
          }
          disposeApi = () => api[Symbol.dispose]();
          closeGroup = () => group.close({ close: disposeApi });
          const attachment = {
            request,
            aggregateId: 'account',
            userId: 'member',
            revision: 1,
            storageGeneration: 0,
            offline: true,
            boundClaims: {
              aggregateId: 'account',
              identity: { memberId: 'first' },
              projection: {},
              identityBindings: {},
            },
          };
          await expect(api.attach(attachment, provider)).rejects.toBe(rejected);
          await firstClosing.promise;
          await expect(api.attach(attachment, provider)).rejects.toBe(
            cleanupFailure,
          );
          expect(runtimeKeys).toHaveLength(1);
          expect(namespaces[0]!.close).not.toHaveBeenCalled();

          const unrelated = api.attach(
            {
              ...attachment,
              boundClaims: {
                aggregateId: 'account',
                identity: { memberId: 'second' },
                projection: {},
                identityBindings: {},
              },
            },
            provider,
          );
          void unrelated.catch(() => undefined);
          await entered.promise;
          expect(runtimeKeys).toHaveLength(2);
          expect(runtimeKeys[1]).not.toBe(runtimeKeys[0]);
          disposeApi();
          await expect(unrelated).rejects.toMatchObject({
            code: 'node-tab-detached',
          });
          await closeGroup();
          expect(namespaces[0]!.close).not.toHaveBeenCalled();
          expect(namespaces[1]!.close).toHaveBeenCalledOnce();
        } finally {
          disposeApi();
          await closeGroup();
          provider[Symbol.dispose]();
          for (const modulePath of [
            '@zerospin/browser/connectedUser',
            '@zerospin/browser/Node/makeWorkerConnections',
            '@zerospin/browser/Node/makeNodeNamespaceLease',
            '@zerospin/browser/AggregateNode/aggregateSessionDiscovery',
            '@zerospin/browser/AggregateNode/resolveAggregateNode',
            '@zerospin/browser/AggregateNode/makeAggregateWorkerRuntime',
          ]) {
            vi.doUnmock(modulePath);
          }
          vi.resetModules();
        }
      }),
  );

  it.effect.each([
    { name: 'releases the namespace after storage drains', failure: undefined },
    {
      name: 'finishes cleanup but retains exclusion on failure',
      failure: new Error('Connections could not close'),
    },
  ])('$name', ({ failure }) =>
    Effect.promise(async () => {
      const entered = Promise.withResolvers<void>();
      const drained = Promise.withResolvers<void>();
      const released: string[] = [];
      const record = (name: string) => () => {
        released.push(name);
      };
      const closing = closeNodeStorageOwner({
        connections: {
          close() {
            released.push('connections');
            if (failure) throw failure;
          },
        },
        synchronization: { stop: record('synchronization') },
        node: { close: record('node') },
        runtime: {
          dispose: async () => {
            released.push('runtime');
          },
        },
        storage: {
          async close() {
            released.push('storage');
            entered.resolve();
            await drained.promise;
            if (failure) throw new Error('Storage could not close');
          },
        },
        namespace: {
          async close() {
            released.push('namespace');
          },
        },
      });
      const pending = [
        'connections',
        'synchronization',
        'node',
        'runtime',
        'storage',
      ];
      try {
        await entered.promise;
        expect(released).toEqual(pending);
      } finally {
        drained.resolve();
      }
      if (failure) await expect(closing).rejects.toBe(failure);
      else await closing;
      expect(released).toEqual(failure ? pending : [...pending, 'namespace']);
    }),
  );
});
