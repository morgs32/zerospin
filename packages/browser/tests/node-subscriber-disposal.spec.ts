import { describe, expect, it } from '@effect/vitest';
import { makeAggregateSharedWorkerRoutingKey } from '@zerospin/browser/AggregateNode/aggregateNodeRequest';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import type { makeAggregateWorkerRuntime } from '@zerospin/browser/AggregateNode/makeAggregateWorkerRuntime';
import type { resolveAggregateNode } from '@zerospin/browser/AggregateNode/resolveAggregateNode';
import { subscribe as subscribeAggregate } from '@zerospin/browser/AggregateNode/subscribe/subscribe';
import type { IAggregateNodeResolution } from '@zerospin/browser/AggregateNode/verifiedAggregateAdmission';
import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import { makeBrowserSessionSubscription } from '@zerospin/browser/Node/makeBrowserSessionSubscription';
import { makeNodeCommandInterests } from '@zerospin/browser/Node/makeNodeCommandInterests';
import type { makeWorkerConnections } from '@zerospin/browser/Node/makeWorkerConnections';
import { subscribe as subscribeService } from '@zerospin/browser/ServiceNode/subscribe/subscribe';
import type {
  AggregateNode,
  IAggregateNodeState,
} from '@zerospin/core/AggregateNode/AggregateNode';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { makeNodeSubscriptions } from '@zerospin/core/Node/makeNodeSubscriptions';
import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
  IServiceNodeStream,
} from '@zerospin/core/Node/types';
import type {
  IServiceNodeSnapshot,
  IServiceNodeState,
  ServiceNode,
} from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import { RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

/** Own RPC capability disposal and deterministic callback barriers. */
function makeSink<VIEW, STATE>() {
  const delivered: VIEW[] = [];
  const states: STATE[] = [];
  const releases = new Set<ReturnType<typeof Promise.withResolvers<void>>>();
  let held:
    | {
        entered: ReturnType<typeof Promise.withResolvers<void>>;
        release: ReturnType<typeof Promise.withResolvers<void>>;
      }
    | undefined;
  let resets = 0;
  const failed = Promise.withResolvers<void>();
  const sink = new RpcStub<{
    view(delivery: VIEW): Promise<void | 'gap'>;
    state(state: STATE): Promise<void>;
    failed(): Promise<void>;
    reset(options: {
      preservePending: boolean;
      generation: number;
    }): Promise<void>;
  }>({
    async view(snapshot: VIEW): Promise<void | 'gap'> {
      const barrier = held;
      held = undefined;
      if (barrier !== undefined) {
        barrier.entered.resolve();
        await barrier.release.promise;
      }
      delivered.push(snapshot);
    },

    async state(state: STATE) {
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

const serviceSnapshot: IServiceNodeSnapshot = {
  identity: {
    apiUrl: 'https://subscription.example',
    publishableKey: 'pub_subscription',
    systemName: 'subscription',
    serviceName: 'account',
    serviceVersion: 1,
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'member',
    claims: {},
    definitionHash: 'subscription',
  },
  state,
  metadata: {
    nodeId: 'node_owned',
    sessionKey: 'subscription',
    serviceIndex: 1,
    dispositionChainHash: '1'.repeat(64),
    admittedThroughPushIndex: 1,
    pushPaused: false,
  },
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
        const old = makeSink<IServiceNodeDelivery, IServiceNodeState>();
        const replacement = makeSink<IServiceNodeDelivery, IServiceNodeState>();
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

/*
 * Exercise each browser subscription with controlled Node deliveries.
 * 1. Replace a sink while a delivery is in flight.
 * 2. Reset that replacement, then deliver both old and current generations.
 * 3. Forward sign-out only to the active sink and release it on disposal.
 */
describe('Browser subscription delivery fences', () => {
  it.effect(
    'Aggregate keeps replacement and reset interests after an old final callback completes',
    () =>
      Effect.gen(function* () {
        const interests = makeNodeCommandInterests<IAggregateNodeCommand>();
        const subscription = makeBrowserSessionSubscription();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => subscription.dispose()),
        );
        const command: IAggregateNodeCommand = {
          id: null,
          nodeId: null,
          nodeIndex: null,
          pushIndex: null,
          sessionId: 'sesn_owned',
          sessionIndex: 1,
          kind: 'actor',
          commandName: 'record',
          contractVersion: 1,
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId: 'account',
          actorName: 'member',
          actorVersion: 1,
          sessionName: 'member',
          claims: { aggregateId: 'account' },
          payload: '{}',
          stagingOutcome: {
            result: 1,
            completedAt: '2026-10-26T00:00:00.000Z',
          },
        };
        const request = {
          sessionId: 'sesn_owned' as const,
          pendingCommands: [command],
        };
        const snapshot: IAggregateNodeDelivery = {
          _tag: 'Snapshot',
          generation: 0,
          identity: {
            apiUrl: 'https://subscription.example',
            publishableKey: 'pub_subscription',
            systemName: 'subscription',
            aggregateName: 'account',
            aggregateVersion: 1,
            aggregateId: 'account',
            actorName: 'member',
            actorVersion: 1,
            sessionName: 'member',
            claims: { aggregateId: 'account' },
            definitionHash: 'subscription',
          },
          state,
          metadata: {
            nodeId: 'node_owned',
            aggregateId: 'account',
            sessionKey: 'subscription',
            aggregateIndex: 1,
            dispositionChainHash: '1'.repeat(64),
            admittedThroughPushIndex: 1,
            pushPaused: false,
          },
          nodeIndex: 2,
          pushIndex: 1,
          outcomeIndex: 1,
          resources: [],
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
                aggregateIndex: 1,
                failure: null,
              },
            },
          ],
        };
        const callbacks: Parameters<AggregateNode['subscribe']>[0][] = [];
        const signOutNotifications: ((
          state: IAggregateNodeState,
        ) => Promise<void>)[] = [];
        let current = true;
        const unsubscribed: number[] = [];
        const node: Pick<AggregateNode, 'subscribe'> = {
          subscribe: async sink => {
            const index = callbacks.length;
            callbacks.push(sink);
            return {
              detach: () => {
                unsubscribed.push(index);
              },
              closed: new Promise<never>(() => {}),
            };
          },
        };
        const old = makeSink<IAggregateNodeDelivery, IAggregateNodeState>();
        const replacement = makeSink<
          IAggregateNodeDelivery,
          IAggregateNodeState
        >();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            old.close();
            replacement.close();
          }),
        );
        const subscribe = (sink: typeof old.sink) =>
          subscribeAggregate({
            request,
            interests,
            sink,
            node,
            subscription,
            check: () => {},
            isCurrent: () => current,
            isDetached: () => false,
            onReset: () => {},
            registerSignOutNotification: notify =>
              signOutNotifications.push(notify),
          });
        // 1 — A retired sink cannot consume the replacement’s interests.
        yield* subscribe(old.sink);
        expect(() =>
          interests.add([
            { ...command, sessionIndex: 2 },
            { ...command, payload: 'conflicting' },
          ]),
        ).toThrow();
        expect(interests.read()).toEqual([command]);
        const oldBarrier = old.holdNext();
        const oldDelivery = callbacks[0]!.view(snapshot);
        yield* Effect.promise(() => oldBarrier.entered.promise);
        yield* subscribe(replacement.sink);
        expect(unsubscribed).toEqual([0]);
        oldBarrier.release.resolve();
        yield* Effect.promise(() => oldDelivery);
        expect(interests.read()).toEqual(request.pendingCommands);

        // 2 — Deliveries can span a reset or start after it.
        const resetBarrier = replacement.holdNext();
        const resetDelivery = callbacks[1]!.view(snapshot);
        yield* Effect.promise(() => resetBarrier.entered.promise);
        yield* Effect.promise(() =>
          callbacks[1]!.reset!({ generation: 1, preservePending: false }),
        );
        expect(replacement.resetCount()).toBe(1);
        expect(interests.read()).toEqual([]);
        interests.add(request.pendingCommands);
        resetBarrier.release.resolve();
        yield* Effect.promise(() => resetDelivery);
        expect(interests.read()).toEqual(request.pendingCommands);
        // A late invocation can also start after reset, before the replacement snapshot.
        yield* Effect.promise(() => callbacks[1]!.view(snapshot));
        expect(interests.read()).toEqual(request.pendingCommands);
        const fresh = { ...snapshot, generation: 1 };
        yield* Effect.promise(() => callbacks[1]!.view(fresh));
        expect(interests.read()).toEqual([]);
        expect(replacement.delivered).toEqual([snapshot, fresh]);

        // 3 — Sign-out survives loss of the binding until disposal.
        current = false;
        const signedOut = {
          ...state,
          authentication: 'signed-out',
          blockedWork: true,
          nodeId: snapshot.metadata.nodeId,
          nodeIndex: snapshot.nodeIndex,
          pushIndex: snapshot.pushIndex,
          admittedThroughPushIndex: snapshot.metadata.admittedThroughPushIndex,
          outcomeIndex: snapshot.outcomeIndex,
          pushPaused: snapshot.metadata.pushPaused,
        };
        yield* Effect.promise(() => signOutNotifications[0]!(signedOut));
        yield* Effect.promise(() => signOutNotifications[1]!(signedOut));
        expect(old.states).toEqual([]);
        expect(replacement.states).toEqual([signedOut]);

        subscription.dispose();
        yield* Effect.promise(() => signOutNotifications[1]!(signedOut));
        expect(replacement.states).toEqual([signedOut]);
        interests.add(request.pendingCommands);
        yield* Effect.promise(() => callbacks[1]!.view(snapshot));
        expect(replacement.delivered).toHaveLength(2);
        expect(interests.read()).toEqual(request.pendingCommands);
        expect(unsubscribed).toEqual([0, 1]);
      }),
  );

  it.effect(
    'Service keeps replacement and reset interests after an old final callback completes',
    () =>
      Effect.gen(function* () {
        const interests = makeNodeCommandInterests<IServiceNodeCommand>();
        const subscription = makeBrowserSessionSubscription();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => subscription.dispose()),
        );
        const command: IServiceNodeCommand = {
          id: null,
          nodeId: null,
          nodeIndex: null,
          pushIndex: null,
          sessionId: 'sesn_owned',
          sessionIndex: 1,
          kind: 'actor',
          commandName: 'record',
          contractVersion: 1,
          serviceName: 'account',
          actorName: 'member',
          actorVersion: 1,
          sessionName: 'member',
          claims: {},
          payload: '{}',
          stagingOutcome: {
            result: 1,
            completedAt: '2026-10-26T00:00:00.000Z',
          },
        };
        const request = {
          sessionId: 'sesn_owned' as const,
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
        const callbacks: Parameters<ServiceNode['subscribe']>[0][] = [];
        const signOutNotifications: ((
          state: IServiceNodeState,
        ) => Promise<void>)[] = [];
        let current = true;
        const unsubscribed: number[] = [];
        const node: Pick<ServiceNode, 'subscribe'> = {
          subscribe: async sink => {
            const index = callbacks.length;
            callbacks.push(sink);
            return {
              detach: () => {
                unsubscribed.push(index);
              },
              closed: new Promise<never>(() => {}),
            };
          },
        };
        const old = makeSink<IServiceNodeDelivery, IServiceNodeState>();
        const replacement = makeSink<IServiceNodeDelivery, IServiceNodeState>();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            old.close();
            replacement.close();
          }),
        );
        const subscribe = (sink: typeof old.sink) =>
          subscribeService({
            request,
            interests,
            sink,
            node,
            subscription,
            check: () => {},
            isCurrent: () => current,
            isDetached: () => false,
            onReset: () => {},
            registerSignOutNotification: notify =>
              signOutNotifications.push(notify),
          });
        // 1 — A retired sink cannot consume the replacement’s interests.
        yield* subscribe(old.sink);
        const oldBarrier = old.holdNext();
        const oldDelivery = callbacks[0]!.view(snapshot);
        yield* Effect.promise(() => oldBarrier.entered.promise);
        yield* subscribe(replacement.sink);
        expect(unsubscribed).toEqual([0]);
        oldBarrier.release.resolve();
        yield* Effect.promise(() => oldDelivery);
        expect(interests.read()).toEqual(request.pendingCommands);

        // 2 — Deliveries can span a reset or start after it.
        const resetBarrier = replacement.holdNext();
        const resetDelivery = callbacks[1]!.view(snapshot);
        yield* Effect.promise(() => resetBarrier.entered.promise);
        yield* Effect.promise(() =>
          callbacks[1]!.reset!({ generation: 1, preservePending: false }),
        );
        expect(replacement.resetCount()).toBe(1);
        expect(interests.read()).toEqual([]);
        interests.add(request.pendingCommands);
        resetBarrier.release.resolve();
        yield* Effect.promise(() => resetDelivery);
        expect(interests.read()).toEqual(request.pendingCommands);
        // A late invocation can also start after reset, before the replacement snapshot.
        yield* Effect.promise(() => callbacks[1]!.view(snapshot));
        expect(interests.read()).toEqual(request.pendingCommands);
        const fresh = { ...snapshot, generation: 1 };
        yield* Effect.promise(() => callbacks[1]!.view(fresh));
        expect(interests.read()).toEqual([]);
        expect(replacement.delivered).toEqual([snapshot, fresh]);

        // 3 — Sign-out survives loss of the binding until disposal.
        current = false;
        const signedOut = {
          ...state,
          authentication: 'signed-out',
          blockedWork: true,
          nodeId: snapshot.metadata.nodeId,
          nodeIndex: snapshot.nodeIndex,
          pushIndex: snapshot.pushIndex,
          admittedThroughPushIndex: snapshot.metadata.admittedThroughPushIndex,
          outcomeIndex: snapshot.outcomeIndex,
          pushPaused: snapshot.metadata.pushPaused,
        };
        yield* Effect.promise(() => signOutNotifications[0]!(signedOut));
        yield* Effect.promise(() => signOutNotifications[1]!(signedOut));
        expect(old.states).toEqual([]);
        expect(replacement.states).toEqual([signedOut]);

        subscription.dispose();
        yield* Effect.promise(() => signOutNotifications[1]!(signedOut));
        expect(replacement.states).toEqual([signedOut]);
        interests.add(request.pendingCommands);
        yield* Effect.promise(() => callbacks[1]!.view(snapshot));
        expect(replacement.delivered).toHaveLength(2);
        expect(interests.read()).toEqual(request.pendingCommands);
        expect(unsubscribed).toEqual([0, 1]);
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
        const origin = makeSink<IServiceNodeDelivery, IServiceNodeState>();
        const observer = makeSink<IServiceNodeDelivery, IServiceNodeState>();
        for (const [sessionId, recipient] of [
          ['sesn_origin', origin],
          ['sesn_observer', observer],
        ] as const) {
          const subscription = makeBrowserSessionSubscription();
          subscription.bindSession(sessionId);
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
          admissionRejection: null,
          failure: null,
        });
        expect(observer.states).toEqual([
          { ...currentState, admissionRejection: null, failure: null },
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
            systemName: 'cleanup',
            aggregateName: 'account',
            aggregateVersion: 1,
            actorName: 'member',
            actorVersion: 1,
            sessionName: 'member',
            claimsSchema: Schema.Struct({
              aggregateId: Schema.String,
              memberId: Schema.String,
            }),
            models: {},
            contracts: {},
          });
          const request = {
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
            boundClaims: { aggregateId: 'account', memberId: 'first' },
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
              boundClaims: { aggregateId: 'account', memberId: 'second' },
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

  it.effect(
    'holds namespace exclusion until owned storage finishes draining',
    () =>
      Effect.promise(async () => {
        const entered = Promise.withResolvers<void>();
        const drained = Promise.withResolvers<void>();
        const released: string[] = [];
        const closing = closeNodeStorageOwner({
          connections: {
            close: () => {
              released.push('connections');
            },
          },
          synchronization: {
            stop: () => {
              released.push('synchronization');
            },
          },
          node: {
            close: () => {
              released.push('node');
            },
          },
          runtime: {
            dispose: async () => {
              released.push('runtime');
            },
          },
          storage: {
            close: async () => {
              released.push('storage');
              entered.resolve();
              await drained.promise;
            },
          },
          namespace: {
            close: async () => {
              released.push('namespace');
            },
          },
        });
        try {
          await entered.promise;
          expect(released).toEqual([
            'connections',
            'synchronization',
            'node',
            'runtime',
            'storage',
          ]);
        } finally {
          drained.resolve();
          await closing;
        }
        expect(released).toEqual([
          'connections',
          'synchronization',
          'node',
          'runtime',
          'storage',
          'namespace',
        ]);
      }),
  );

  it.effect(
    'finishes independent cleanup and retains exclusion after failure',
    () =>
      Effect.promise(async () => {
        const firstFailure = new Error('Connections could not close');
        const laterFailure = new Error('Storage could not close');
        const entered = Promise.withResolvers<void>();
        const drained = Promise.withResolvers<void>();
        const released: string[] = [];
        const failure = closeNodeStorageOwner({
          connections: {
            close: () => {
              released.push('connections');
              throw firstFailure;
            },
          },
          synchronization: {
            stop: () => {
              released.push('synchronization');
            },
          },
          node: {
            close: () => {
              released.push('node');
            },
          },
          runtime: {
            dispose: async () => {
              released.push('runtime');
            },
          },
          storage: {
            close: async () => {
              released.push('storage');
              entered.resolve();
              await drained.promise;
              throw laterFailure;
            },
          },
          namespace: {
            close: async () => {
              released.push('namespace');
            },
          },
        }).then(
          () => null,
          error => error,
        );
        try {
          await entered.promise;
          expect(released).toEqual([
            'connections',
            'synchronization',
            'node',
            'runtime',
            'storage',
          ]);
        } finally {
          drained.resolve();
          await failure;
        }
        expect(await failure).toBe(firstFailure);
        expect(released).toEqual([
          'connections',
          'synchronization',
          'node',
          'runtime',
          'storage',
        ]);
      }),
  );
});
