import { describe, expect, it } from '@effect/vitest';
import type { ISessionId } from '@zerospin/core/aggregateSession/types';
import { makeNodeSqlGate } from '@zerospin/core/Node/makeNodeSqlGate';
import { makeNodeSubscriptions } from '@zerospin/core/Node/makeNodeSubscriptions';
import type {
  INodePublication,
  IServiceNodeDelivery,
  IServiceNodeStream,
} from '@zerospin/core/Node/types';
import { drizzle } from 'drizzle-orm/sqlite-proxy';

import {
  assignedA,
  assignedB,
  baselineResource,
} from './fixtures/recovery/counter.ts';

const actor = {
  serviceName: 'account',
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'member',
  claims: {},
};
const service: IServiceNodeStream['snapshot'] = {
  identity: {
    apiUrl: 'https://subscription.example',
    publishableKey: 'pub_subscription',
    systemName: 'subscription',
    ...actor,
    serviceVersion: 1,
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
    serviceIndex: 0,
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

function controlledSource(
  capture: (
    requests: readonly IServiceNodeStream['command'][],
  ) => Promise<IServiceNodeStream['snapshot']> = async () => service,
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
  return {
    gate,
    subscriptions: makeNodeSubscriptions<IServiceNodeStream>({ gate, capture }),
  };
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
  ...actor,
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
  id: assignedA,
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

const absent = {
  ...allocation,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  resolution: null,
};
const second = { ...allocation, sessionIndex: 2, nodeIndex: 2, pushIndex: 2 };
const next = {
  ...change,
  afterNodeIndex: 1,
  nodeIndex: 2,
  pushIndex: 2,
  evidence: [{ original: { ...command, ...second }, resolution: null }],
};
const final = {
  ...change,
  afterNodeIndex: 2,
  nodeIndex: 3,
  pushIndex: 2,
  outcomeIndex: 1,
  metadata: {
    ...service.metadata,
    serviceIndex: 1,
    dispositionChainHash: '1'.repeat(64),
    admittedThroughPushIndex: 2,
  },
  evidence: [{ original: { ...command, ...allocation }, resolution }],
};

function observer(
  sessionId: ISessionId,
  requests: IServiceNodeStream['command'][] = [],
) {
  const views: IServiceNodeDelivery[] = [];
  let received = Promise.withResolvers<void>();
  return {
    sessionId,
    requests: () => requests,
    views,
    async through(nodeIndex: number) {
      while (views.at(-1)?.nodeIndex !== nodeIndex) await received.promise;
    },
    async view(delivery: IServiceNodeDelivery) {
      views.push(delivery);
      received.resolve();
      received = Promise.withResolvers<void>();
    },
  };
}

function heldSubscriber(requests: IServiceNodeStream['command'][] = []) {
  const slow = observer(command.sessionId, requests);
  const release = Promise.withResolvers<void>();
  return {
    ...slow,
    release: release.resolve,
    async view(delivery: IServiceNodeDelivery) {
      await slow.view(delivery);
      await release.promise;
    },
  };
}

describe('Node subscriber publication', () => {
  // 1. Freeze capture and queue a peer write. 2. Let only the peer finish. 3. Resume the held subscriber.
  it('registers a contiguous tail under the SQL gate while a peer is still installing', async () => {
    const capturing = Promise.withResolvers<void>();
    const releaseCapture = Promise.withResolvers<void>();
    const { subscriptions, gate } = controlledSource(async () => {
      capturing.resolve();
      await releaseCapture.promise;
      return service;
    });
    const slow = heldSubscriber();
    const fast = observer('sesn_fast');
    // 1 — The SQL gate covers capture and registration together.
    const attach = subscriptions.subscribe(slow);
    await capturing.promise;
    const other = subscriptions.subscribe(fast);
    const metadata = {
      ...service.metadata,
      serviceIndex: 1,
      dispositionChainHash: '1'.repeat(64),
    };
    const write = gate.run(async () => {
      subscriptions.publish({
        ...change,
        metadata,
        pushIndex: 0,
        evidence: [],
      });
    });
    // 2 — The peer can install while the first callback is held.
    releaseCapture.resolve();
    await other;
    await write;
    await fast.through(1);
    expect(slow.views).toEqual([
      { ...service, _tag: 'Snapshot', generation: 0 },
    ]);
    expect(fast.views).toMatchObject([
      { _tag: 'Snapshot', nodeIndex: 0 },
      {
        _tag: 'Delta',
        generation: 0,
        afterNodeIndex: 0,
        nodeIndex: 1,
        metadata,
        delta: change.delta,
      },
    ]);
    // 3 — Both subscribers must see the same tail.
    slow.release();
    await attach;
    await subscriptions.drainLocalTasks();
    expect(slow.views).toEqual(fast.views);
  });

  // 1. Hold publication inside a commit. 2. Replay the same evidence with a public failure.
  it('delivers recovery evidence only after commit and again on an exact retry', async () => {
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
    const { subscriptions, gate } = controlledSource(async requests => ({
      ...service,
      state,
      commandCoverage: requests.length ? [absent] : [],
    }));
    const recovering = observer('sesn_new', [command]);
    const peer = observer('sesn_other');
    const owner = observer(command.sessionId);
    await subscriptions.subscribe(recovering);
    await subscriptions.subscribe(peer);
    await subscriptions.subscribe(owner);
    const published = Promise.withResolvers<void>();
    const releaseCommit = Promise.withResolvers<void>();
    // 1 — No subscriber can install an uncommitted allocation.
    const commit = gate.run(async () => {
      subscriptions.publish({ ...change, state });
      published.resolve();
      await releaseCommit.promise;
    });
    await published.promise;
    for (const { views } of [recovering, peer, owner]) {
      expect(views).toHaveLength(1);
    }
    releaseCommit.resolve();
    await commit;
    await subscriptions.drainLocalTasks();
    // 2 — Keep the private admission rejection with its Session.
    const localFailure = {
      ...failure,
      code: 'unavailable',
      message: 'Unavailable',
    };
    subscriptions.publish({
      ...change,
      afterNodeIndex: 1,
      state: { ...state, localAvailability: 'failed', failure: localFailure },
    });
    await subscriptions.drainLocalTasks();
    const retained = [{ ...allocation, resolution: null }];
    expect(recovering.views.map(view => view.commandCoverage)).toEqual([
      [absent],
      retained,
      retained,
    ]);
    expect(recovering.views[2]).toMatchObject({
      afterNodeIndex: 1,
      nodeIndex: 1,
      delta: change.delta,
    });
    expect(peer.views.map(view => view.commandCoverage)).toEqual([[], [], []]);
    expect(owner.views.slice(0, 2).map(view => view.state)).toEqual([
      state,
      state,
    ]);
    const blocked = {
      ...service.state,
      blockedWork: true,
      admissionBlocked: true,
    };
    for (const { views } of [peer, recovering]) {
      expect(views.map(view => view.state)).toEqual([
        blocked,
        blocked,
        { ...blocked, localAvailability: 'failed', failure: localFailure },
      ]);
    }
  });

  it('coalesces a held tail by row without losing an allocation or downgrading a final', async () => {
    const { subscriptions } = controlledSource();
    const slow = heldSubscriber();
    const attach = subscriptions.subscribe(slow);
    await slow.through(0);
    const row = { ...baselineResource, amount: 1 };
    const other = { ...row, id: 'cnt_other' };
    const deleted = [{ modelName: 'counter', id: row.id }];
    subscriptions.publish({
      ...change,
      delta: {
        upserted: [row],
        deleted: [{ modelName: other.modelName, id: other.id }],
      },
    });
    subscriptions.publish({
      ...next,
      delta: { upserted: [{ ...row, amount: 2 }, other], deleted: [] },
    });
    subscriptions.publish({ ...final, delta: { upserted: [], deleted } });
    subscriptions.publish({
      ...final,
      afterNodeIndex: 3,
      evidence: change.evidence,
    });
    expect(slow.views).toHaveLength(1);
    slow.release();
    await attach;
    await subscriptions.drainLocalTasks();
    expect(slow.views).toMatchObject([
      { _tag: 'Snapshot' },
      {
        _tag: 'Delta',
        afterNodeIndex: 0,
        nodeIndex: 3,
        pushIndex: 2,
        outcomeIndex: 1,
        metadata: final.metadata,
        delta: { upserted: [other], deleted },
        commandCoverage: [
          { ...allocation, resolution },
          { ...second, resolution: null },
        ],
      },
    ]);
  });

  it('recaptures all outstanding originals only for the subscriber exceeding 256 rows and evidence combined', async () => {
    const requests: IServiceNodeStream['command'][] = [];
    const captures: (readonly IServiceNodeStream['command'][])[] = [];
    let snapshot = service;
    const { subscriptions } = controlledSource(async pending => {
      captures.push(pending);
      return snapshot;
    });
    const slow = heldSubscriber(requests);
    const fast = observer('sesn_other');
    const attach = subscriptions.subscribe({
      ...slow,
      sessionId: 'sesn_recovering',
    });
    await slow.through(0);
    await subscriptions.subscribe(fast);
    // Only this subscriber requests the allocation, making exactly 257 entries.
    requests.push(command);
    const deleted = Array.from({ length: 256 }, (_, index) => ({
      modelName: 'counter',
      id: 'cnt_' + index,
    }));
    subscriptions.publish({ ...change, delta: { upserted: [], deleted } });
    await fast.through(1);
    expect(fast.views[1]).toMatchObject({ _tag: 'Delta', delta: { deleted } });
    subscriptions.publish(next);
    await fast.through(2);
    // The journal adds two interests after overflow, before the recapture.
    requests.push(
      { ...command, sessionIndex: 2 },
      { ...command, sessionIndex: 3 },
    );
    snapshot = {
      ...service,
      nodeIndex: 3,
      pushIndex: 2,
      outcomeIndex: 1,
      metadata: final.metadata,
      commandCoverage: [
        { ...allocation, resolution },
        { ...second, resolution: null },
        { ...absent, sessionIndex: 3 },
      ],
    };
    subscriptions.publish(final);
    expect(slow.views).toHaveLength(1);
    slow.release();
    await attach;
    await subscriptions.drainLocalTasks();
    expect(captures).toEqual([[], [], requests]);
    expect(slow.views[1]).toEqual({
      ...snapshot,
      _tag: 'Snapshot',
      generation: 0,
    });
    expect(fast.views.map(view => view._tag)).toEqual([
      'Snapshot',
      'Delta',
      'Delta',
      'Delta',
    ]);
    expect(fast.views.every(view => !view.commandCoverage.length)).toBe(true);
  });

  it.each([
    { cause: 'missed commit', start: 0, result: undefined, delivered: [] },
    {
      cause: 'installation gap',
      start: 1,
      result: 'gap',
      delivered: [{ _tag: 'Delta', afterNodeIndex: 1, nodeIndex: 2 }],
    },
  ] as const)(
    'recaptures only the subscriber with a $cause and resumes deltas',
    async ({ start, result, delivered }) => {
      let snapshot: IServiceNodeStream['snapshot'] = {
        ...service,
        nodeIndex: start,
      };
      const { subscriptions } = controlledSource(async () => snapshot);
      const behind = observer('sesn_behind');
      const current = observer('sesn_current');
      await subscriptions.subscribe({
        ...behind,
        async view(delivery) {
          await behind.view(delivery);
          if (delivery._tag === 'Delta' && delivery.nodeIndex === 2) {
            return result;
          }
          return;
        },
      });
      snapshot = { ...service, nodeIndex: 1 };
      await subscriptions.subscribe(current);
      for (const nodeIndex of [2, 3]) {
        snapshot = { ...service, nodeIndex };
        subscriptions.publish({
          ...change,
          afterNodeIndex: nodeIndex - 1,
          nodeIndex,
          pushIndex: 0,
          evidence: [],
        });
        await subscriptions.drainLocalTasks();
      }
      const resumed = { _tag: 'Delta', afterNodeIndex: 2, nodeIndex: 3 };
      expect(behind.views).toMatchObject([
        { _tag: 'Snapshot', nodeIndex: start },
        ...delivered,
        { _tag: 'Snapshot', nodeIndex: 2 },
        resumed,
      ]);
      expect(current.views).toMatchObject([
        { _tag: 'Snapshot', nodeIndex: 1 },
        { _tag: 'Delta', afterNodeIndex: 1, nodeIndex: 2 },
        resumed,
      ]);
    },
  );

  it('recaptures a reversed publication without delivering the invalid delta', async () => {
    const { subscriptions } = controlledSource(async () => ({
      ...service,
      nodeIndex: 1,
    }));
    const peer = observer('sesn_peer');
    await subscriptions.subscribe(peer);
    subscriptions.publish({ ...change, afterNodeIndex: 1, nodeIndex: 0 });
    await subscriptions.drainLocalTasks();
    expect(peer.views.map(view => view._tag)).toEqual(['Snapshot', 'Snapshot']);
  });

  it('refuses a gap on initial installation without attaching a live tail', async () => {
    const { subscriptions } = controlledSource();
    const peer = observer('sesn_peer');
    await expect(
      subscriptions.subscribe({
        ...peer,
        async view(delivery) {
          await peer.view(delivery);
          return 'gap' as const;
        },
      }),
    ).rejects.toMatchObject({ code: 'session-node-index-gap' });
    subscriptions.publish(change);
    await subscriptions.drainLocalTasks();
    expect(peer.views.map(view => view._tag)).toEqual(['Snapshot']);
  });

  const partition = 'session-snapshot-pending-partition-invalid';
  it.each([
    {
      fault: 'a duplicate request',
      requests: [command, command],
      coverage: [absent],
      code: 'node-snapshot-pending-ids-invalid',
    },
    { fault: 'an omitted original', coverage: [] },
    { fault: 'a repeated original', coverage: [absent, absent] },
    {
      fault: 'a different name',
      coverage: [{ ...absent, commandName: 'other' }],
    },
    {
      fault: 'a different Session',
      coverage: [{ ...absent, sessionId: 'sesn_other' as const }],
    },
    { fault: 'a different index', coverage: [{ ...absent, sessionIndex: 2 }] },
  ])(
    'refuses $fault before disclosing a snapshot',
    async ({ requests = [command], coverage, code = partition }) => {
      const { subscriptions } = controlledSource(async () => ({
        ...service,
        commandCoverage: coverage,
      }));
      const peer = observer('sesn_recovery', requests);
      await expect(subscriptions.subscribe(peer)).rejects.toMatchObject({
        code,
      });
      expect(peer.views).toEqual([]);
    },
  );

  it('withdraws only the journal subscriber that requested a conflicting original', async () => {
    const { subscriptions } = controlledSource(async requests => ({
      ...service,
      commandCoverage: requests.length ? [absent] : [],
    }));
    const recovering = observer('sesn_new', [{ ...command, payload: '[]' }]);
    const peer = observer('sesn_observer');
    const { closed } = await subscriptions.subscribe(recovering);
    await subscriptions.subscribe(peer);
    subscriptions.publish(change);
    await expect(closed).resolves.toMatchObject({
      _tag: 'Failed',
      cause: { code: 'node-command-input-conflict' },
    });
    await subscriptions.drainLocalTasks();
    subscriptions.publish(next);
    await subscriptions.drainLocalTasks();
    expect(peer.views.map(view => view.nodeIndex)).toEqual([0, 1, 2]);
    expect(recovering.views).toMatchObject([
      { _tag: 'Snapshot', nodeIndex: 0, commandCoverage: [absent] },
    ]);
  });

  it.each([
    { field: 'commandName', changed: { commandName: 'other' } },
    { field: 'nodeId', changed: { nodeId: 'node_other' } },
    { field: 'nodeIndex', changed: { nodeIndex: 2 } },
    { field: 'pushIndex', changed: { pushIndex: 2 } },
    {
      field: 'resolution',
      changed: {},
      conflicting: { ...resolution, id: assignedB },
    },
  ])(
    'refuses a conflicting queued $field before delivering the tail',
    async ({ changed, conflicting = resolution }) => {
      const { subscriptions } = controlledSource();
      const slow = heldSubscriber();
      const attach = subscriptions.subscribe(slow);
      await slow.through(0);
      const original = { ...command, ...allocation };
      subscriptions.publish({
        ...change,
        evidence: [{ original, resolution }],
      });
      subscriptions.publish({
        ...change,
        afterNodeIndex: 1,
        evidence: [
          { original: { ...original, ...changed }, resolution: conflicting },
        ],
      });
      await expect(attach).rejects.toMatchObject({
        code: 'session-staged-coordinate-conflict',
      });
      slow.release();
      await subscriptions.drainLocalTasks();
      expect(slow.views.map(view => view._tag)).toEqual(['Snapshot']);
    },
  );

  it('detaches before the frozen first installation finishes', async () => {
    const { subscriptions } = controlledSource();
    const slow = heldSubscriber();
    const attachment = new AbortController();
    const attached = subscriptions.subscribe(slow, attachment.signal);
    await slow.through(0);
    attachment.abort();
    await expect(attached).rejects.toMatchObject({ code: 'node-tab-detached' });
    await subscriptions.drainLocalTasks();
    slow.release();
  });

  it('stops tracking originals when a preserving reset becomes destructive', async () => {
    const { subscriptions } = controlledSource();
    const tracked: IServiceNodeStream['command'][] = [];
    const modes: boolean[] = [];
    await subscriptions.subscribe({
      ...observer(command.sessionId),
      trackOwnCommand: input => tracked.push(input),
      reset: async ({ preservePending }) => {
        modes.push(preservePending);
      },
    });
    await subscriptions.prepareReset(undefined, true);
    subscriptions.trackOriginal(command);
    subscriptions.trackOriginal({ ...command, sessionId: 'sesn_other' });
    const resume = await subscriptions.prepareReset();
    subscriptions.trackOriginal({ ...command, sessionIndex: 2 });
    expect(modes).toEqual([true, false]);
    expect(tracked).toEqual([command]);
    resume();
    await subscriptions.drainLocalTasks();
  });
});
