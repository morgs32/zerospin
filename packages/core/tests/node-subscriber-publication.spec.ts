import { describe, expect, it } from '@effect/vitest';
import { makeNodeSqlGate } from '@zerospin/core/Node/makeNodeSqlGate';
import { makeNodeSubscriptions } from '@zerospin/core/Node/makeNodeSubscriptions';
import type {
  IAggregateNodeStream,
  INodeDelivery,
  INodePublication,
  INodeStream,
  IServiceNodeDelivery,
  IServiceNodeStream,
} from '@zerospin/core/Node/types';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import * as Effect from 'effect/Effect';

const initial = {
  identity: {
    apiUrl: 'https://subscription.example',
    publishableKey: 'pub_subscription',
    systemName: 'subscription',
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'member',
    claims: {},
    definitionHash: 'subscription',
  },
  state: {
    localAvailability: 'available',
    authentication: 'remembered',
    synchronization: 'offline',
    blockedWork: false,
    admissionRejection: null,
    failure: null,
  },
  metadata: {
    nodeId: 'node_shared',
    sessionKey: 'subscription',
    admittedThroughPushIndex: 0,
    pushPaused: false,
    dispositionChainHash: '0'.repeat(64),
  },
  nodeIndex: 0,
  pushIndex: 0,
  outcomeIndex: 0,
  resources: [],
  commandCoverage: [],
};

const aggregate: IAggregateNodeStream['snapshot'] = {
  ...initial,
  identity: {
    ...initial.identity,
    aggregateName: 'account',
    aggregateVersion: 1,
    aggregateId: 'shared',
  },
  metadata: { ...initial.metadata, aggregateId: 'shared', aggregateIndex: 0 },
};
const service: IServiceNodeStream['snapshot'] = {
  ...initial,
  identity: { ...initial.identity, serviceName: 'account', serviceVersion: 1 },
  metadata: { ...initial.metadata, serviceIndex: 0 },
};

function controlledSource<STREAM extends INodeStream>(
  snapshot: STREAM['snapshot'],
) {
  const unexpectedSql = async (): Promise<never> => {
    throw new Error('Controlled commits do not execute SQL');
  };
  const gate = makeNodeSqlGate(
    drizzle({ get: unexpectedSql, all: unexpectedSql, run: unexpectedSql }),
    cause => {
      throw cause;
    },
  );
  const capturing = Promise.withResolvers<void>();
  const releaseCapture = Promise.withResolvers<void>();
  const source = { snapshot };
  const subscriptions = makeNodeSubscriptions<STREAM>({
    gate,
    capture: async requests => {
      capturing.resolve();
      await releaseCapture.promise;
      return {
        ...source.snapshot,
        commandCoverage: source.snapshot.commandCoverage.filter(entry =>
          requests.some(
            command =>
              command.sessionId === entry.sessionId &&
              command.sessionIndex === entry.sessionIndex,
          ),
        ),
      };
    },
  });
  return { source, subscriptions, gate, capturing, releaseCapture };
}

const command = {
  sessionId: 'sesn_journal',
  sessionIndex: 1,
  commandName: 'increment',
  id: null,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  kind: 'actor',
  contractVersion: 1,
  serviceName: 'account',
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'member',
  claims: {},
  payload: '{}',
  stagingOutcome: { result: 1, completedAt: '2026-10-26T00:00:00.000Z' },
} satisfies IServiceNodeStream['command'];
const allocation = {
  sessionId: command.sessionId,
  sessionIndex: 1,
  commandName: 'increment',
  nodeId: 'node_shared',
  nodeIndex: 1,
  pushIndex: 1,
};
const resolution = {
  id: 'cmd_account_019e0010-1234-7800-8000-000000000001',
  commandName: 'increment',
  serviceIndex: 1,
  failure: null,
} satisfies NonNullable<
  IServiceNodeDelivery['commandCoverage'][number]['resolution']
>;
const change: INodePublication<IServiceNodeStream> = {
  identity: service.identity,
  state: service.state,
  metadata: service.metadata,
  afterNodeIndex: 0,
  nodeIndex: 1,
  pushIndex: 1,
  outcomeIndex: 0,
  delta: { upserted: [], deleted: [] },
  evidence: [{ original: { ...command, ...allocation }, resolution: null }],
};

describe('Node subscriber publication', () => {
  for (const [snapshot, checkpoint] of [
    [aggregate, { ...aggregate.metadata, aggregateIndex: 1 }],
    [service, { ...service.metadata, serviceIndex: 1 }],
  ] as const) {
    // 1. Hold capture and queue a write. 2. Let only the fast subscriber finish installation.
    it.effect(
      `installs a contiguous ${'aggregateIndex' in checkpoint ? 'Aggregate' : 'Service'} tail while another initial apply is frozen`,
      () =>
        Effect.promise(async () => {
          const { subscriptions, gate, capturing, releaseCapture } =
            controlledSource(snapshot);
          const slow: INodeDelivery<INodeStream>[] = [];
          const fast: INodeDelivery<INodeStream>[] = [];
          const releaseSlow = Promise.withResolvers<void>();
          const fastApplied = Promise.withResolvers<void>();
          const attach = subscriptions.subscribe({
            sessionId: 'sesn_slow',
            requests: () => [],
            view: async delivery => {
              slow.push(delivery);
              await releaseSlow.promise;
            },
          });
          // 1 — No commit can land between reading the snapshot and registering the live tail.
          await capturing.promise;
          const other = subscriptions.subscribe({
            sessionId: 'sesn_fast',
            requests: () => [],
            view: async delivery => {
              fast.push(delivery);
              if (delivery.nodeIndex === 1) fastApplied.resolve();
            },
          });
          const metadata = {
            ...checkpoint,
            dispositionChainHash: '1'.repeat(64),
          };
          const write = gate.run(async () => {
            subscriptions.publish({
              identity: snapshot.identity,
              state: snapshot.state,
              metadata,
              afterNodeIndex: 0,
              nodeIndex: 1,
              pushIndex: 0,
              outcomeIndex: 0,
              delta: { upserted: [], deleted: [] },
              evidence: [],
            });
          });
          // 2 — The second subscriber can apply the write while the first is still installing the snapshot.
          releaseCapture.resolve();
          await write;
          await other;
          await fastApplied.promise;
          expect(slow).toEqual([
            { ...snapshot, _tag: 'Snapshot', generation: 0 },
          ]);
          expect(fast).toMatchObject([
            { _tag: 'Snapshot', nodeIndex: 0 },
            {
              _tag: 'Delta',
              generation: 0,
              afterNodeIndex: 0,
              nodeIndex: 1,
              metadata,
              delta: { upserted: [], deleted: [] },
            },
          ]);
          releaseSlow.resolve();
          await attach;
          await subscriptions.drainLocalTasks();
          expect(slow).toEqual(fast);
          subscriptions.cancel();
        }),
    );
  }

  // 1. Hold the publishing SQL turn. 2. Retry at the same position.
  it.effect(
    'delivers private recovery evidence at the captured prefix and on an exact retry',
    () =>
      Effect.promise(async () => {
        const failure = {
          _tag: 'ZerospinError',
          code: 'refused',
          message: 'Private',
          status: null,
          extra: null,
        } satisfies NonNullable<IServiceNodeDelivery['state']['failure']>;
        const state = {
          ...service.state,
          failure,
          blockedWork: true,
          admissionRejection: {
            sessionId: command.sessionId,
            sessionIndex: 1,
            commandName: command.commandName,
            failure,
          },
        };
        const absent = {
          ...allocation,
          nodeId: null,
          nodeIndex: null,
          pushIndex: null,
          resolution: null,
        };
        const { subscriptions, gate, releaseCapture } =
          controlledSource<IServiceNodeStream>({
            ...service,
            state,
            commandCoverage: [absent],
          });
        releaseCapture.resolve();
        const recovering: IServiceNodeDelivery[] = [];
        const observer: IServiceNodeDelivery[] = [];
        await subscriptions.subscribe({
          sessionId: 'sesn_new',
          requests: () => [command],
          view: async delivery => {
            recovering.push(delivery);
          },
        });
        await subscriptions.subscribe({
          sessionId: 'sesn_other',
          requests: () => [],
          view: async delivery => {
            observer.push(delivery);
          },
        });
        // 1 — Neither subscriber can run until the commit leaves the SQL gate.
        const published = Promise.withResolvers<void>();
        const releaseCommit = Promise.withResolvers<void>();
        const commit = gate.run(async () => {
          subscriptions.publish({ ...change, state });
          published.resolve();
          await releaseCommit.promise;
        });
        await published.promise;
        expect(recovering).toHaveLength(1);
        expect(observer).toHaveLength(1);
        releaseCommit.resolve();
        await commit;
        await subscriptions.drainLocalTasks();
        // 2 — The retry supplies evidence even without new rows or a new position.
        subscriptions.publish({ ...change, afterNodeIndex: 1 });
        await subscriptions.drainLocalTasks();
        expect(recovering.map(view => view.commandCoverage)).toEqual([
          [absent],
          [{ ...allocation, resolution: null }],
          [{ ...allocation, resolution: null }],
        ]);
        expect(recovering[2]).toMatchObject({
          afterNodeIndex: 1,
          nodeIndex: 1,
          delta: change.delta,
        });
        expect(observer.every(view => !view.commandCoverage.length)).toBe(true);
        for (const view of [...observer, ...recovering]) {
          expect(view.state.admissionRejection).toBeNull();
          expect(view.state.failure).toBeNull();
        }
        subscriptions.cancel();
      }),
  );

  // 1. Queue writes behind the initial view. 2. Inspect the merged delivery.
  it.effect(
    'coalesces a held tail by row while keeping each allocation and final',
    () =>
      Effect.promise(async () => {
        const { subscriptions, releaseCapture } =
          controlledSource<IServiceNodeStream>(service);
        releaseCapture.resolve();
        const slow: IServiceNodeDelivery[] = [];
        const slowSnapshotStarted = Promise.withResolvers<void>();
        const releaseSnapshot = Promise.withResolvers<void>();
        const attach = subscriptions.subscribe({
          sessionId: command.sessionId,
          requests: () => [],
          view: async delivery => {
            slow.push(delivery);
            slowSnapshotStarted.resolve();
            await releaseSnapshot.promise;
          },
        });
        // 1 — Two allocations touch the same row before a final deletes it.
        await slowSnapshotStarted.promise;
        const row = {
          id: 'cnt_shared',
          modelName: 'counter',
          version: 1,
          amount: 1,
          createdAt: new Date('2026-10-26T00:00:00.000Z'),
          updatedAt: new Date('2026-10-26T00:00:00.000Z'),
        };
        const other = { ...row, id: 'cnt_other' };
        const second = {
          ...allocation,
          sessionIndex: 2,
          nodeIndex: 2,
          pushIndex: 2,
        };
        subscriptions.publish({
          ...change,
          delta: { upserted: [row, other], deleted: [] },
        });
        subscriptions.publish({
          ...change,
          afterNodeIndex: 1,
          nodeIndex: 2,
          pushIndex: 2,
          delta: { upserted: [{ ...row, amount: 2 }], deleted: [] },
          evidence: [{ original: { ...command, ...second }, resolution: null }],
        });
        const metadata = {
          ...service.metadata,
          serviceIndex: 1,
          dispositionChainHash: '1'.repeat(64),
          admittedThroughPushIndex: 2,
        };
        const deleted = [{ modelName: 'counter', id: row.id }];
        subscriptions.publish({
          ...change,
          afterNodeIndex: 2,
          nodeIndex: 3,
          pushIndex: 2,
          outcomeIndex: 1,
          metadata,
          delta: { upserted: [], deleted },
          evidence: [{ original: { ...command, ...allocation }, resolution }],
        });
        expect(slow).toHaveLength(1);
        // 2 — Each allocation must survive the row replacement.
        releaseSnapshot.resolve();
        await attach;
        await subscriptions.drainLocalTasks();
        expect(slow).toHaveLength(2);
        expect(slow[1]).toMatchObject({
          _tag: 'Delta',
          afterNodeIndex: 0,
          nodeIndex: 3,
          pushIndex: 2,
          outcomeIndex: 1,
          metadata,
          delta: { upserted: [other], deleted },
          commandCoverage: [
            { ...allocation, resolution },
            { ...second, resolution: null },
          ],
        });
        subscriptions.cancel();
      }),
  );

  // 1. Exceed only the slow subscriber’s limit. 2. Recover at the latest commit.
  it.effect(
    'limits a frozen backlog to 256 rows and evidence entries combined and recaptures outstanding originals',
    () =>
      Effect.promise(async () => {
        const { subscriptions, source, releaseCapture } =
          controlledSource<IServiceNodeStream>(service);
        releaseCapture.resolve();
        const slow: IServiceNodeDelivery[] = [];
        const fast: IServiceNodeDelivery[] = [];
        const releaseSnapshot = Promise.withResolvers<void>();
        const slowSnapshotStarted = Promise.withResolvers<void>();
        const fastFirstDelta = Promise.withResolvers<void>();
        const fastSecondDelta = Promise.withResolvers<void>();
        const requests: IServiceNodeStream['command'][] = [];
        const attach = subscriptions.subscribe({
          sessionId: command.sessionId,
          requests: () => requests,
          view: async delivery => {
            slow.push(delivery);
            slowSnapshotStarted.resolve();
            await releaseSnapshot.promise;
          },
        });
        await slowSnapshotStarted.promise;
        await subscriptions.subscribe({
          sessionId: 'sesn_other',
          requests: () => [],
          view: async delivery => {
            fast.push(delivery);
            if (delivery.nodeIndex === 1) fastFirstDelta.resolve();
            if (delivery.nodeIndex === 2) fastSecondDelta.resolve();
          },
        });
        // 1 — The observer gets 256 entries. Private evidence puts only the held lease over its limit.
        requests.push(
          command,
          { ...command, sessionIndex: 2 },
          { ...command, sessionIndex: 3 },
        );
        const deleted = Array.from({ length: 256 }, (_, index) => ({
          modelName: 'counter',
          id: 'cnt_' + index,
        }));
        subscriptions.publish({ ...change, delta: { upserted: [], deleted } });
        await fastFirstDelta.promise;
        expect(fast[1]).toMatchObject({ _tag: 'Delta', delta: { deleted } });
        const second = {
          ...allocation,
          sessionIndex: 2,
          nodeIndex: 2,
          pushIndex: 2,
        };
        subscriptions.publish({
          ...change,
          afterNodeIndex: 1,
          nodeIndex: 2,
          pushIndex: 2,
          evidence: [{ original: { ...command, ...second }, resolution: null }],
        });
        await fastSecondDelta.promise;
        const metadata = {
          ...service.metadata,
          serviceIndex: 1,
          dispositionChainHash: '1'.repeat(64),
          admittedThroughPushIndex: 1,
        };
        source.snapshot = {
          ...service,
          nodeIndex: 3,
          pushIndex: 2,
          outcomeIndex: 1,
          metadata,
          commandCoverage: [
            { ...allocation, resolution },
            { ...second, resolution: null },
            {
              ...allocation,
              sessionIndex: 3,
              nodeId: null,
              nodeIndex: null,
              pushIndex: null,
              resolution: null,
            },
          ],
        };
        subscriptions.publish({
          ...change,
          afterNodeIndex: 2,
          nodeIndex: 3,
          pushIndex: 2,
          outcomeIndex: 1,
          metadata,
          evidence: [{ original: { ...command, ...allocation }, resolution }],
        });
        expect(slow).toHaveLength(1);
        // 2 — Capture after release so the final and outstanding inputs share one prefix.
        releaseSnapshot.resolve();
        await attach;
        await subscriptions.drainLocalTasks();
        expect(slow[1]).toEqual({
          ...source.snapshot,
          _tag: 'Snapshot',
          generation: 0,
        });
        expect(fast.map(view => view._tag)).toEqual([
          'Snapshot',
          'Delta',
          'Delta',
          'Delta',
        ]);
        expect(fast.every(view => !view.commandCoverage.length)).toBe(true);
        subscriptions.cancel();
      }),
  );

  // 1. Miss a commit. 2. Have the installer report a separate gap.
  it.effect(
    'recovers only the subscriber with a missing commit or a reported installation gap',
    () =>
      Effect.promise(async () => {
        const { subscriptions, source, releaseCapture } =
          controlledSource<IServiceNodeStream>(service);
        releaseCapture.resolve();
        const behind: IServiceNodeDelivery[] = [];
        const current: IServiceNodeDelivery[] = [];
        await subscriptions.subscribe({
          sessionId: 'sesn_behind',
          requests: () => [],
          view: async delivery => {
            behind.push(delivery);
            if (delivery._tag === 'Delta' && delivery.nodeIndex === 3) {
              return 'gap';
            }
            return;
          },
        });
        // 1 — The late attachment already includes the missed commit.
        source.snapshot = { ...service, nodeIndex: 1 };
        await subscriptions.subscribe({
          sessionId: 'sesn_current',
          requests: () => [],
          view: async delivery => {
            current.push(delivery);
          },
        });
        // 2 — Only the first subscriber reports a gap when installing position 3.
        for (const nodeIndex of [2, 3, 4]) {
          source.snapshot = { ...service, nodeIndex };
          subscriptions.publish({
            ...change,
            afterNodeIndex: nodeIndex - 1,
            nodeIndex,
            pushIndex: 0,
            evidence: [],
          });
          await subscriptions.drainLocalTasks();
        }
        expect(behind).toMatchObject([
          { _tag: 'Snapshot', nodeIndex: 0 },
          { _tag: 'Snapshot', nodeIndex: 2 },
          { _tag: 'Delta', afterNodeIndex: 2, nodeIndex: 3 },
          { _tag: 'Snapshot', nodeIndex: 3 },
          { _tag: 'Delta', afterNodeIndex: 3, nodeIndex: 4 },
        ]);
        expect(current.map(view => view._tag)).toEqual([
          'Snapshot',
          'Delta',
          'Delta',
          'Delta',
        ]);
        subscriptions.cancel();
      }),
  );

  // 1. Omit a requested original. 2. Try a conflicting original at the same key.
  it.effect(
    'refuses a snapshot that omits an outstanding original and does not leak a mismatched recovery input',
    () =>
      Effect.promise(async () => {
        const { subscriptions, source, releaseCapture } =
          controlledSource<IServiceNodeStream>(service);
        releaseCapture.resolve();
        const received: IServiceNodeDelivery[] = [];
        const subscriber = {
          sessionId: 'sesn_new' as const,
          requests: () => [{ ...command, payload: '[]' }],
          view: async (delivery: IServiceNodeDelivery) => {
            received.push(delivery);
          },
        };
        // 1 — Missing coverage cannot establish readiness.
        await expect(subscriptions.subscribe(subscriber)).rejects.toMatchObject(
          {
            code: 'session-snapshot-pending-partition-invalid',
          },
        );
        // 2 — Explicit absence is valid. The subsequent allocation belongs to another input.
        source.snapshot = {
          ...service,
          commandCoverage: [
            {
              ...allocation,
              nodeId: null,
              nodeIndex: null,
              pushIndex: null,
              resolution: null,
            },
          ],
        };
        const recovering = await subscriptions.subscribe(subscriber);
        const observer: number[] = [];
        await subscriptions.subscribe({
          sessionId: 'sesn_observer',
          requests: () => [],
          view: async delivery => {
            observer.push(delivery.nodeIndex);
          },
        });
        subscriptions.publish(change);
        await expect(recovering.closed).resolves.toMatchObject({
          _tag: 'Failed',
          cause: { code: 'node-command-input-conflict' },
        });
        await subscriptions.drainLocalTasks();
        subscriptions.publish({
          ...change,
          afterNodeIndex: 1,
          nodeIndex: 2,
          evidence: [],
        });
        await subscriptions.drainLocalTasks();
        expect(observer).toEqual([0, 1, 2]);
        expect(received).toMatchObject([{ _tag: 'Snapshot', nodeIndex: 0 }]);
        subscriptions.cancel();
      }),
  );

  // 1. Freeze the first view. 2. Withdraw before it finishes.
  it.effect(
    'detaches during an initial apply without waiting for the frozen subscriber',
    () =>
      Effect.promise(async () => {
        const { subscriptions, releaseCapture } =
          controlledSource<IServiceNodeStream>(service);
        releaseCapture.resolve();
        const initialViewStarted = Promise.withResolvers<void>();
        const releaseSnapshot = Promise.withResolvers<void>();
        const attachment = new AbortController();
        // 1 — The caller has no detach callback until the first view installs.
        const attached = subscriptions.subscribe(
          {
            sessionId: command.sessionId,
            requests: () => [],
            view: async () => {
              initialViewStarted.resolve();
              await releaseSnapshot.promise;
            },
          },
          attachment.signal,
        );
        await initialViewStarted.promise;
        // 2 — Local work must drain even while the remote callback is pending.
        attachment.abort();
        await expect(attached).rejects.toMatchObject({
          code: 'node-tab-detached',
        });
        await subscriptions.drainLocalTasks();
        releaseSnapshot.resolve();
      }),
  );
});
