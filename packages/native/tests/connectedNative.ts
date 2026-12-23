import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import * as rpc from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import type { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import { onTestFinished, vi } from 'vitest';

import { gameSessionDefinition } from '../../../examples/tic-tac-toe/src/gameSessionDefinition.ts';
import { openMemory } from '../../../tests/support/openTestDb.ts';
import { decodeAggregateNativeSessionInputs } from '../src/decodeAggregateNativeSessionInputs.ts';
import { makeNativeNodeDb } from '../src/makeNativeNodeDb.ts';
import { makeNativeSession } from '../src/makeNativeSession.ts';
import * as native from '../src/openNativeSqlite.ts';

export const game = {
  sessionDefinition: gameSessionDefinition,
  configuration: {
    apiUrl: 'https://game.test',
    publishableKey: 'pub_game',
    aggregateId: 'gam_one',
    claims: {
      aggregateId: 'gam_one',
      userId: 'user_one',
      instanceId: 'gam_one',
    },
    credentials: {},
  },
};
export const inputs = decodeAggregateNativeSessionInputs(game);

// Keep both files across opens and replace only the in-memory Node view.
export async function nativeFiles(request = inputs.request) {
  const clients: ISqliteClient[] = [];
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const client of clients) client.sqlite3.close(client.db);
  });
  const { identity } = await makeAggregateNodeDefinition(
    request,
    inputs.claims,
    game.configuration.aggregateId,
  );
  const key = await sessionKey(identity);
  const snapshot = {
    environment:
      request.apiUrl === game.configuration.apiUrl ? 'production' : 'dev',
    ...identity,
    aggregateIndex: 0,
    dispositionChainHash: '0'.repeat(64),
    resolvedThrough: 0,
    resources: [],
  };
  const getSnapshot = vi.fn(async () => ({
    link: null,
    result: { _tag: 'Success', success: snapshot },
  }));
  const registerNode = vi.fn(async () => ({
    link: null,
    result: { _tag: 'Success', success: 'registered' },
  }));
  const openSession = vi.fn().mockReturnValue({ getSnapshot, registerNode });
  const gateway: Pick<rpc.ISyncTargetApi<GatewayApi>, 'aggregate'> &
    Disposable = {
    aggregate: () => ({ authenticate: () => ({ openSession }) }),
    [Symbol.dispose]: () => undefined,
  };
  vi.spyOn(rpc, 'newSyncRpcSession').mockReturnValue(gateway);
  const files = new Map<string, ISqliteClient>();
  async function create(name: string) {
    const client = await openMemory();
    clients.push(client);
    files.set(name, {
      ...client,
      sqlite3: {
        ...client.sqlite3,
        statements: (db, query) =>
          client.sqlite3.statements(db, query, { unscoped: true }),
        close: () => {},
      },
    });
  }
  const nodeName = `node_${key}`;
  const replicaName = `session_${key}`;
  await create(nodeName);
  await create(replicaName);
  await create(':memory:');
  const present = new Set<string>();
  vi.spyOn(native, 'nativeSqliteExists').mockImplementation(name =>
    present.has(name),
  );
  const opened = vi
    .spyOn(native, 'openNativeSqlite')
    .mockImplementation((name, options) => {
      const client = files.get(name);
      if (!client) throw new Error(`Unexpected Native file ${name}`);
      client.sqlite3.exec(
        client.db,
        options?.readOnly ? 'PRAGMA query_only=ON' : 'PRAGMA query_only=OFF',
      );
      if (!options?.readOnly) present.add(name);
      return client;
    });
  return {
    node: makeNativeNodeDb(files.get(nodeName)!),
    replica: makeNativeNodeDb(files.get(replicaName)!),
    nodeName,
    replicaName,
    present,
    opened,
    getSnapshot,
    registerNode,
    snapshot,
    openSession,
    freshView: () => create(':memory:'),
  };
}

export async function connectedSession(request = inputs.request) {
  const files = await nativeFiles(request);
  const holdRejection = vi.fn<() => Promise<void>>();
  vi.stubGlobal('navigator', { onLine: false });
  const held = Promise.withResolvers<{
    producer: AggregateNode;
    commandCoverage: IAggregateNodeDelivery['commandCoverage'];
  }>();
  const release = Promise.withResolvers<void>();
  const deliveryFinished = Promise.withResolvers<void>();
  const snapshots: IAggregateNodeDelivery[] = [];
  const subscribe = AggregateNode.prototype.subscribe;
  vi.spyOn(AggregateNode.prototype, 'subscribe').mockImplementation(
    function (this: AggregateNode, subscriber, signal) {
      return subscribe.call(
        this,
        {
          ...subscriber,
          view: async delivery => {
            if (delivery._tag === 'Snapshot') snapshots.push(delivery);
            if (delivery.state.admissionRejection) await holdRejection();
            if (delivery._tag !== 'Delta' || !delivery.commandCoverage.length) {
              return subscriber.view(delivery);
            }
            held.resolve({
              producer: this,
              commandCoverage: delivery.commandCoverage,
            });
            await release.promise;
            return subscriber.view(delivery).finally(deliveryFinished.resolve);
          },
        },
        signal,
      );
    },
  );
  const push = vi.spyOn(AggregateNodeSynchronization.prototype, 'push');
  const accept = vi.spyOn(AggregateNode.prototype, 'accept');
  const changed = vi.fn();
  const configuration = { ...game.configuration, apiUrl: request.apiUrl };
  const session = await makeNativeSession({ ...game, configuration, changed });
  onTestFinished(session.dispose);
  onTestFinished(() => release.resolve());
  changed.mockImplementation(session.snapshot);
  return {
    ...files,
    session,
    snapshots,
    holdRejection,
    push,
    accept,
    changed,
    allocation: held.promise,
    deliver() {
      release.resolve();
      return deliveryFinished.promise;
    },
  };
}
