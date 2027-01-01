import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import type { IAggregateResourceRequest } from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import {
  AggregateRepoSocketClientMessageSchema,
  AggregateSocketServerMessageSchema,
  type IAggregateSocketServerMessage,
} from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { ResourceEnvelopeJsonCodec } from '@zerospin/core/models/ResourceEnvelopeJsonCodec';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import * as rpc from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import type { IResult, IZerospinError } from '@zerospin/error';
import type { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import * as Schema from 'effect/Schema';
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
  const checkpoint = {
    aggregateIndex: snapshot.aggregateIndex,
    dispositionChainHash: snapshot.dispositionChainHash,
  };
  const viewFor = (position: typeof checkpoint) =>
    aggregateCheckpointView('a'.repeat(64), position);
  const encodeResource = Schema.encodeSync(
    Schema.fromJsonString(ResourceEnvelopeJsonCodec),
  );
  const readResourceChanges = vi.fn((request: IAggregateResourceRequest) => ({
    rows: ('afterIndex' in request && request.afterIndex === null
      ? resources
      : []
    )
      .map(resource => ({
        lastIndex: 0,
        modelName: resource.modelName,
        resourceId: resource.id,
        deleted: false as const,
        resource: encodeResource(resource),
      }))
      .sort((left, right) =>
        left.modelName === right.modelName
          ? left.resourceId.localeCompare(right.resourceId)
          : left.modelName.localeCompare(right.modelName),
      ),
    cursor: null,
    checkpoint,
    view: viewFor(checkpoint),
  }));
  const sendFrame = Schema.encodeSync(
    Schema.fromJsonString(AggregateSocketServerMessageSchema),
  );
  const readFrame = Schema.decodeUnknownSync(
    Schema.fromJsonString(AggregateRepoSocketClientMessageSchema),
  );
  const sockets = new Set<NativeFixtureSocket>();
  class NativeFixtureSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 3;

    readyState = NativeFixtureSocket.CONNECTING;
    constructor(_url: URL) {
      super();
      sockets.add(this);
      queueMicrotask(() => {
        if (this.readyState !== NativeFixtureSocket.CONNECTING) return;
        this.readyState = NativeFixtureSocket.OPEN;
        this.dispatchEvent(new Event('open'));
        this.receive({ type: 'ready' });
      });
    }
    receive(frame: IAggregateSocketServerMessage) {
      if (this.readyState === NativeFixtureSocket.OPEN) {
        this.dispatchEvent(
          new MessageEvent('message', { data: sendFrame(frame) }),
        );
      }
    }
    send(data: string) {
      const frame = readFrame(data);
      if (frame.type === 'readResourceChanges') {
        this.receive({
          type: 'resourcePage',
          page: readResourceChanges(frame.request),
        });
      } else if (frame.type === 'readPushResolutions') {
        this.receive({
          type: 'pushResolutions',
          through: frame.through,
          resolutions: [],
          hasMore: false,
        });
      } else if (frame.type === 'follow') {
        if (frame.view !== viewFor(frame.checkpoint)) {
          throw new Error(
            'Fixture follow requires the checkpoint’s view proof',
          );
        }
        this.receive({ type: 'following' });
      }
    }
    close() {
      if (this.readyState === NativeFixtureSocket.CLOSED) return;
      this.readyState = NativeFixtureSocket.CLOSED;
      sockets.delete(this);
      this.dispatchEvent(new CloseEvent('close', { code: 1000 }));
    }
  }
  vi.stubGlobal('WebSocket', NativeFixtureSocket);
  const deliverFrame = (frame: IAggregateSocketServerMessage) => {
    for (const socket of sockets) {
      socket.dispatchEvent(
        new MessageEvent('message', { data: sendFrame(frame) }),
      );
    }
  };
  const registerNode = vi.fn<
    () => Promise<{ link: null; result: IResult<string, IZerospinError> }>
  >(async () => ({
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
    .mockReturnValue({ registerNode, createWebSocketTicket });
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
    readResourceChanges,
    deliverFrame,
    viewFor,
    disconnect: () => {
      for (const socket of sockets) socket.close();
    },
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
  vi.stubGlobal('navigator', { onLine: true });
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
  vi.stubGlobal('navigator', { onLine: false });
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
