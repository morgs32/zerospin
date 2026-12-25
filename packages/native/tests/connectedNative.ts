import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import * as rpc from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import type { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import { onTestFinished, vi } from 'vitest';

import { gameSessionDefinition } from '../../../examples/tic-tac-toe/src/gameSessionDefinition.ts';
import { decodeAggregateNativeSessionInputs } from '../src/decodeAggregateNativeSessionInputs.ts';
import { makeNativeNodeDb } from '../src/makeNativeNodeDb.ts';
import { makeNativeSession } from '../src/makeNativeSession.ts';
import * as native from '../src/openNativeSqlite.ts';

import { nativeSqliteFile } from './nativeSqliteFile.ts';

export const game = {
  sessionDefinition: gameSessionDefinition,
  configuration: {
    apiUrl: 'https://game.test',
    publishableKey: 'pub_game',
    aggregateId: 'gam_one',
    localAccountId: 'guest',
    identity: { userId: 'user_one' },
    credentials: {},
  },
};
export const inputs = decodeAggregateNativeSessionInputs(game);

// Keep both files across opens and replace only the in-memory Node view.
export async function nativeFiles(
  request = inputs.request,
  claims = inputs.claims,
  resources: IEncodedResourceShape[] = [],
) {
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const { identity } = await makeAggregateNodeDefinition(
    request,
    claims,
    claims.aggregateId,
  );
  const key = await sessionKey(identity);
  const snapshot = {
    environment:
      request.apiUrl === game.configuration.apiUrl ? 'production' : 'dev',
    ...identity,
    aggregateIndex: 0,
    dispositionChainHash: '0'.repeat(64),
    resolvedThrough: 0,
    resources,
  };
  const getSnapshot = vi.fn(async () => ({
    link: null,
    result: { _tag: 'Success', success: snapshot },
  }));
  const registerNode = vi.fn(async () => ({
    link: null,
    result: { _tag: 'Success', success: 'registered' },
  }));
  const createWebSocketTicket = vi.fn(async () => ({
    link: null,
    result: {
      _tag: 'Success',
      success: {
        ...snapshot,
        ticket: 'native-ticket',
        openProof: {
          signature: 'native-proof',
          expiresAt: snapshot.claims.expiresAt ?? null,
        },
      },
    },
  }));
  const openSession = vi.fn().mockReturnValue({ createWebSocketTicket });
  const renewSession = vi
    .fn()
    .mockReturnValue({ getSnapshot, registerNode, createWebSocketTicket });
  const gateway: Pick<rpc.ISyncTargetApi<GatewayApi>, 'aggregate'> &
    Disposable = {
    aggregate: () => ({
      authenticate: () => ({
        openSession,
        renewSession,
      }),
    }),
    [Symbol.dispose]: () => undefined,
  };
  vi.spyOn(rpc, 'newSyncRpcSession').mockReturnValue(gateway);
  const files = new Map<string, ISqliteClient>();
  const spare: ISqliteClient[] = [];
  async function create(name: string) {
    files.set(name, await nativeSqliteFile());
  }
  const nodeName = `node_${key}`;
  const replicaName = `session_${key}`;
  await create('native_sessions');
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
      const client = files.get(name) ?? spare.pop();
      if (!client) throw new Error(`Unexpected Native file ${name}`);
      files.set(name, client);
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
    createWebSocketTicket,
    renewSession,
    registerNode,
    snapshot,
    openSession,
    freshView: () => create(':memory:'),
    freshPair: async () => {
      await create(':memory:');
      spare.push(await nativeSqliteFile(), await nativeSqliteFile());
    },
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
