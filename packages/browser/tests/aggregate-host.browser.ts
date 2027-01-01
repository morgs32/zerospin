import { RoutePattern } from '@remix-run/route-pattern';
import { makeAggregateSharedWorkerRoutingKey } from '@zerospin/browser/AggregateNode/aggregateNodeRequest';
import { aggregateSessionDiscovery } from '@zerospin/browser/AggregateNode/aggregateSessionDiscovery';
import type { AggregateSharedWorkerApi } from '@zerospin/browser/AggregateNode/AggregateSharedWorkerApi';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { selectConnectedUser } from '@zerospin/browser/connectedUser';
import { makeStandaloneAggregateSession } from '@zerospin/browser/makeStandaloneAggregateSession';
import { acquireWorkerPort } from '@zerospin/browser/Node/acquireWorkerPort';
import { assertWorkerArtifact } from '@zerospin/browser/Node/assertWorkerArtifact';
import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import { makeNodeNamespaceLease } from '@zerospin/browser/Node/makeNodeNamespaceLease';
import { openAggregateNodeExecution } from '@zerospin/browser/Node/nodeExecution';
import { makeAggregateNodeNamespace } from '@zerospin/browser/Node/nodeStorageNamespaces';
import { openWaSqliteNodeStorage } from '@zerospin/browser/Node/openWaSqliteNodeStorage';
import { makeAggregateSharedWorkerName } from '@zerospin/browser/sharedWorkerNames';
import { makeStagedCommandJournal } from '@zerospin/browser/stagedCommandJournal/makeStagedCommandJournal';
import { makeStandaloneWorkerRuntime } from '@zerospin/browser/StandaloneNode/makeStandaloneWorkerRuntime';
import { standaloneStorageKey } from '@zerospin/browser/StandaloneNode/standaloneIdentity';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import { aggregateNodeMetadata } from '@zerospin/core/AggregateNode/aggregateNodeTables';
import { readAggregateNodeMetadata } from '@zerospin/core/AggregateNode/readAggregateNodeMetadata';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { nextCommandUuidV7 } from '@zerospin/core/contracts/nextCommandUuidV7';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { INodeStream, INodeSubscriber } from '@zerospin/core/Node/types';
import { serviceCheckpointView } from '@zerospin/core/serviceSession/serviceCheckpointView';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { isZerospinError } from '@zerospin/error';
import { makeDrizzleSchemaFromTable, primitives } from '@zerospin/shapes';
import {
  newHttpBatchRpcResponse,
  newMessagePortRpcSession,
  RpcStub,
  RpcTarget,
} from 'capnweb';
import { sql } from 'drizzle-orm';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const counter = makeModel({
  definition: defineModel({ name: 'counter', abbreviation: 'cnt' }),
  version: 1,
  attributes: { amount: primitives.integer() },
  indexes: [],
});
export const models = { counter };
export const increment = makeContract({
  definition: defineAggregateContract('increment'),
  version: 1,
  payload: {},
  result: Schema.Number,
  models: {
    counter: {
      model: models.counter,
      fields: ['createdAt', 'updatedAt', 'amount'],
    },
  },
  operations: { update: counter.operations.update },
  program: Effect.fn('aggregateHostIncrement.program')(function* ({
    db,
    operations,
  }) {
    const row = yield* db.findFirst(counter, {
      where: { id: { eq: 'cnt_host' } },
    });
    if (row === undefined) throw new Error('Missing seeded host counter');
    yield* operations.update({
      resourceId: row.id,
      attributes: { amount: row.amount + 1 },
    });
    return row.amount + 1;
  }),
});
const createCounter = makeContract({
  definition: defineAggregateContract('createCounter'),
  version: 1,
  payload: {},
  result: Schema.Number,
  operations: { create: counter.operations.create },
  program: Effect.fn('aggregateHost.createCounter')(function* (props) {
    const { operations } = props;
    yield* operations.create({
      resourceId: 'cnt_host',
      attributes: { amount: 1 },
    });
    return 1;
  }),
});
const createCounters = makeContract({
  definition: defineAggregateContract('createCounters'),
  version: 1,
  payload: { offset: primitives.integer() },
  result: Schema.Number,
  operations: { create: counter.operations.create },
  program: Effect.fn('aggregateHostCreateCounters.program')(function* (props) {
    const { payload, operations } = props;
    for (let i = payload.offset; i < payload.offset + 128; i++) {
      yield* operations.create({
        resourceId: `cnt_extra${i}`,
        attributes: { amount: 1 },
      });
    }
    return 128;
  }),
});
export const definition = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ memberId: primitives.text() }),
  systemName: 'hostVerification',
  aggregateName: 'account',
  aggregateVersion: 1,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'counter',
  models,
  contracts: { createCounter, increment, createCounters },
});
export const sqliteWasmUrl = new URL('../dist/sqlite.wasm', import.meta.url)
  .href;

/** Only the dedicated worker for this run delays calls, outside the Node's SQL gate. */
export function installHandoffBarriers<STREAM extends INodeStream>(node: {
  accept(
    command: STREAM['command'],
    nodeId?: string,
    check?: () => void,
  ): ReturnType<AggregateNode['accept']>;
  subscribe(
    subscriber: INodeSubscriber<STREAM>,
    signal?: AbortSignal,
  ): ReturnType<AggregateNode['subscribe']>;
}) {
  const scenario = new URL(globalThis.location.href).searchParams;
  const id = scenario.get('handoff');
  if (!id) return;
  const channel = new BroadcastChannel(id);
  const restart = scenario.get('restart');
  const workerId = crypto.randomUUID();
  let writer: string | undefined;
  let holdingWriter = false;
  const gates = new Map(
    ['first', 'second', 'return', 'third', 'install'].map(
      key => [key, Promise.withResolvers<void>()] as const,
    ),
  );
  channel.onmessage = event => gates.get(event.data)?.resolve();
  const { accept, subscribe } = node;
  node.accept = async function (command, ...args) {
    channel.postMessage(command.sessionIndex);
    if (
      restart === 'conflict' &&
      command.sessionId === writer &&
      !holdingWriter
    ) {
      holdingWriter = true;
      channel.postMessage('held');
      await gates.get('return')?.promise;
      const allocation = await accept.call(this, command, ...args);
      channel.postMessage('return');
      return allocation;
    }
    if (restart === 'cross-tab') {
      const allocation = await accept.call(this, command, ...args);
      if (command.sessionId === writer && command.sessionIndex === 1) {
        await gates.get('return')?.promise;
      }
      return allocation;
    }
    if (restart === 'journal' && writer !== undefined) {
      channel.postMessage('journal');
      await gates.get('first')?.promise;
    }
    if (command.sessionIndex === 3) await gates.get('third')?.promise;
    const allocation = await accept.call(this, command, ...args);
    if (command.sessionIndex === 2) {
      channel.postMessage('retained');
      await gates.get('return')?.promise;
    }
    return allocation;
  };
  node.subscribe = function (subscriber, signal) {
    writer ??= subscriber.sessionId;
    return subscribe.call(
      this,
      {
        ...subscriber,
        async view(delivery) {
          if (restart === 'conflict') {
            const installed = await subscriber.view(delivery);
            for (const entry of delivery.commandCoverage) {
              if (installed !== 'gap' && entry.resolution !== null) {
                channel.postMessage(
                  entry.sessionId === subscriber.sessionId
                    ? 'originResolved'
                    : 'recoveryResolved',
                );
              }
            }
            return installed;
          }
          if (restart === 'cross-tab') {
            if (subscriber.sessionId !== writer) {
              return subscriber.view(delivery);
            }
            if (delivery._tag === 'Snapshot') {
              if (delivery.nodeIndex === 0) return subscriber.view(delivery);
              try {
                return await subscriber.view(delivery);
              } finally {
                channel.postMessage('writerSnapshotReturned');
              }
            }
            if (delivery.nodeIndex === 3 && delivery.delta.upserted.length) {
              return subscriber.view({ ...delivery, afterNodeIndex: 0 });
            }
            const result = await subscriber.view(delivery);
            if (delivery.commandCoverage.length) {
              channel.postMessage(
                delivery.nodeIndex === 1
                  ? 'writerFirstInstalled'
                  : 'peerOriginalInstalled',
              );
            }
            return result;
          }
          if (restart && delivery._tag === 'Snapshot') {
            channel.postMessage({
              workerId,
              nodeId: delivery.metadata.nodeId,
              positions: delivery.commandCoverage.map(entry => [
                entry.nodeIndex,
                entry.pushIndex,
              ]),
            });
            if (delivery.commandCoverage.length > 0) {
              await gates.get('install')?.promise;
            }
            if (restart === 'invalid') {
              return subscriber.view({
                ...delivery,
                metadata: {
                  ...delivery.metadata,
                  // Reach the installer's progress check after journal partitioning.
                  admittedThroughPushIndex: delivery.pushIndex + 1,
                },
              });
            }
          }
          if (delivery._tag !== 'Delta' || !delivery.commandCoverage.length) {
            return subscriber.view(delivery);
          }
          const last = delivery.commandCoverage.at(-1);
          const step = last?.pushIndex
            ? ['first', 'second', 'third'][last.pushIndex - 1]
            : undefined;
          if (step === 'first') channel.postMessage('held');
          if (step) await gates.get(step)?.promise;
          const installed = await subscriber.view(delivery);
          if (installed !== 'gap') channel.postMessage(step);
          return installed;
        },
      },
      signal,
    );
  };
}

export const standaloneDefinition = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  systemName: 'standalone',
  aggregateName: 'draft',
  aggregateVersion: 1,
  actorName: 'guest',
  actorVersion: 1,
  sessionName: 'counter',
  models: { counter },
  contracts: { increment },
});

export async function prepare(
  runId: string,
  apiUrl = `https://plan283-production-host-${runId}.invalid`,
  seedCounter = true,
  pushPaused = true,
) {
  const aggregateId = `host-${runId}`;
  const claims = {
    aggregateId,
    identity: { memberId: runId },
    identityBindings: {},
    projection: {},
  };
  const { revision } = await selectConnectedUser(runId);
  const request = {
    localAccountId: runId,
    apiUrl,
    publishableKey: 'pub_host',
    systemName: definition.systemName,
    aggregateName: definition.aggregateName,
    aggregateVersion: definition.aggregateVersion,
    sessionName: definition.sessionName,
    lock: makeAggregateSessionLock(definition),
  };
  const nodeDefinition = await makeAggregateNodeDefinition(
    request,
    claims,
    aggregateId,
  );
  const key = await sessionKey(nodeDefinition.identity);
  const namespace = makeAggregateNodeNamespace(key);
  const hostName = makeAggregateSharedWorkerName(
    await makeAggregateSharedWorkerRoutingKey(request, aggregateId),
  );
  const lease = makeNodeNamespaceLease(namespace);
  await lease.ready;
  const execution = await openAggregateNodeExecution(
    { sessionDefinition: definition },
    nodeDefinition,
  ).catch(async error => {
    await lease.close();
    throw error;
  });
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  let node: AggregateNode | undefined;
  let nodeId: string;
  try {
    if ((await indexedDB.databases()).some(db => db.name === namespace)) {
      throw new Error('Host fixture requires a fresh test namespace');
    }
    storage = await openWaSqliteNodeStorage({
      namespace,
      sqliteWasmUrl,
      create: true,
    });
    node = new AggregateNode(
      storage.db,
      nodeDefinition,
      execution.view,
      definition,
    );
    await node.initializeConnectedStorage(true);
    await node.initializeBaseline({
      aggregateIndex: 0,
      dispositionChainHash: '0'.repeat(64),
      resolvedThrough: 0,
      resources: seedCounter
        ? [
            {
              modelName: 'counter',
              version: 1,
              id: 'cnt_host',
              amount: 0,
              createdAt: new Date('2026-10-27T00:00:00.000Z'),
              updatedAt: new Date('2026-10-27T00:00:00.000Z'),
            },
          ]
        : [],
    });
    await node.setPushPaused(pushPaused);
    nodeId = (await node.snapshot()).metadata.nodeId;
    await aggregateSessionDiscovery.remember(
      request,
      claims,
      aggregateId,
      revision,
      0,
    );
  } finally {
    await closeNodeStorageOwner({
      ...(node === undefined ? {} : { node }),
      runtime: { dispose: execution.close },
      ...(storage === undefined ? {} : { storage }),
      namespace: lease,
    });
  }
  return {
    runId,
    seedCounter,
    request,
    claims,
    aggregateId,
    key,
    namespace,
    hostName,
    nodeId,
    revision,
    attachment: {
      request,
      aggregateId,
      userId: runId,
      revision,
      offline: true,
      storageGeneration: 0,
    },
  };
}

export type IAggregateHostPrepared = Awaited<ReturnType<typeof prepare>>;

/** Give only a newly seeded fixture an unsupported, nonzero schema stamp. */
export async function prepareAggregateSchemaRefusal(uniqueRunId: string) {
  const prepared = await prepare(uniqueRunId);
  await stampNewerSchema(prepared.namespace);
  return prepared;
}

export async function stampNewerSchema(namespace: string) {
  const lease = makeNodeNamespaceLease(namespace);
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  try {
    await lease.ready;
    storage = await openWaSqliteNodeStorage({
      namespace,
      sqliteWasmUrl,
      create: false,
    });
    await storage.db.run(sql`PRAGMA user_version = 2147483646`);
  } finally {
    await closeNodeStorageOwner({
      ...(storage === undefined ? {} : { storage }),
      namespace: lease,
    });
  }
}

export function input(
  prepared: IAggregateHostPrepared,
  sessionIndex = 1,
): IAggregateNodeCommand {
  return {
    id: null,
    nodeId: null,
    nodeIndex: null,
    pushIndex: null,
    sessionId: `sesn_${prepared.runId}` as const,
    sessionIndex,
    commandName: 'increment',
    contractVersion: 1,
    payload: '{}',
    aggregateName: definition.aggregateName,
    aggregateVersion: definition.aggregateVersion,
    aggregateId: prepared.aggregateId,
    actorName: definition.actorName,
    actorVersion: definition.actorVersion,
    sessionName: definition.sessionName,
    claims: prepared.claims,
    stagingOutcome: {
      result: sessionIndex,
      completedAt: '2026-10-27T01:00:00.000Z',
    },
  };
}

export async function connect(
  prepared: IAggregateHostPrepared,
  workerUrl: string,
  attachment: unknown = prepared.attachment,
) {
  const controller = new AbortController();
  const acquired = await acquireWorkerPort({
    sharedWorkerUrl: workerUrl,
    name: makeAggregateSharedWorkerName(
      await makeAggregateSharedWorkerRoutingKey(
        prepared.request,
        prepared.aggregateId,
      ),
    ),
    signal: controller.signal,
    onError: () => undefined,
  });
  const connection = newMessagePortRpcSession<AggregateSharedWorkerApi>(
    acquired.port,
  );
  const admission = new RpcStub(
    async (): Promise<IAggregateAuthenticationRequest> => ({
      aggregateId: prepared.aggregateId,
      credentials: { token: JSON.stringify(prepared.claims) },
    }),
  );
  try {
    const ready = await connection.ready();
    assertWorkerArtifact(acquired.artifactUrl, ready);
    const api = await connection.attach(attachment, admission);
    let closed = false;
    return {
      api,
      ready,
      async retain(sessionIndex = 1) {
        const subscriber = await api.getStagedCommandSubscriber(
          prepared.nodeId,
        );
        try {
          return await subscriber.receive([input(prepared, sessionIndex)]);
        } finally {
          subscriber[Symbol.dispose]();
        }
      },
      async close() {
        if (closed) return;
        closed = true;
        try {
          await api.dispose();
        } finally {
          admission[Symbol.dispose]();
          connection[Symbol.dispose]();
          controller.abort();
          acquired.close();
        }
      },
    };
  } catch (error) {
    admission[Symbol.dispose]();
    connection[Symbol.dispose]();
    controller.abort();
    acquired.close();
    throw error;
  }
}

export async function inspect(prepared: IAggregateHostPrepared) {
  const lease = makeNodeNamespaceLease(prepared.namespace);
  await lease.ready;
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  try {
    storage = await openWaSqliteNodeStorage({
      namespace: prepared.namespace,
      sqliteWasmUrl,
      create: false,
    });
    return {
      metadata: await storage.db.values(sql`SELECT * FROM nodeMetadata`),
      commands: await storage.db.values(
        sql`SELECT * FROM commands ORDER BY nodeIndex`,
      ),
      resources: await storage.db.values(sql`SELECT * FROM counter`),
      version: await storage.db.values(sql`PRAGMA user_version`),
      ledger: await storage.db.values(
        sql`SELECT * FROM applied_migrations ORDER BY migrationId`,
      ),
      schema: await storage.db.values(
        sql`SELECT type, name, sql FROM sqlite_schema ORDER BY type, name`,
      ),
    };
  } finally {
    await closeNodeStorageOwner({
      ...(storage === undefined ? {} : { storage }),
      namespace: lease,
    });
  }
}

export function installHostClock(params: URLSearchParams, deadline: number) {
  const clockChannel = params.get('clock');
  if (clockChannel) {
    // Only this test's SharedWorker advances to the idle Session's deadline.
    const channel = new BroadcastChannel(clockChannel);
    channel.onmessage = () => {
      Effect.runSync(Clock.Clock).currentTimeMillisUnsafe = () => deadline;
      channel.postMessage('expired');
      channel.close();
    };
  }
}

const HostRecoveryMessageSchema = Schema.Struct({
  afterPushIndex: Schema.optional(Schema.Number),
  through: Schema.optional(Schema.Number),
  request: Schema.optional(
    Schema.Struct({
      afterIndex: Schema.optional(Schema.NullOr(Schema.Number)),
    }),
  ),
  checkpoint: Schema.optional(
    Schema.Struct({
      aggregateIndex: Schema.Number,
      dispositionChainHash: Schema.String,
    }),
  ),

  type: Schema.String,
  view: Schema.optional(Schema.String),
  nodeId: Schema.optional(Schema.String),
  aggregateIndex: Schema.optional(Schema.Number),
  serviceIndex: Schema.optional(Schema.Number),
  outcomeIndex: Schema.optional(Schema.Number),
  dispositionChainHash: Schema.optional(Schema.String),
  command: Schema.optional(
    Schema.Struct({
      nodeId: Schema.String,
      pushIndex: Schema.Number,
      contractVersion: Schema.optional(Schema.Number),
      payload: Schema.optional(Schema.String),
    }),
  ),
});
export type IHostRecoveryMessage = typeof HostRecoveryMessageSchema.Type;
export type IHostRecoveryEvent = {
  type: string;
  worker: boolean;
  nodeId?: string | null | undefined;
  pushIndex?: number | undefined;
  payload?: string | undefined;
  role?: string | undefined;
  commandId?: string;
  outcomeIndex?: number | undefined;
};

export type IHostBackendObservation = {
  initializeActor?: boolean;
  accessFailure?(): Promise<string | undefined>;
  accessUnavailable?(): boolean;
  record(event: Omit<IHostRecoveryEvent, 'worker'>): void;
  historyReplaced(): boolean;
  raceRegistration(): boolean;
  systemStarting(): boolean;
  waitForTicket(): Promise<void>;
};

/** Only opt-in disposable plan283 origins use these backend protocol doubles. */
export function installHostRecoveryTransport(props: {
  gateway(url: URL, observation: IHostBackendObservation): RpcTarget;
  reply(message: IHostRecoveryMessage): unknown;
  aggregateSeed?: readonly { modelName: string; id: string }[];
}) {
  const { gateway, reply } = props;
  const originalFetch = globalThis.fetch;
  const OriginalWebSocket = globalThis.WebSocket;
  const channels = new Map<string, BroadcastChannel>();
  const resumes = new Map<string, number>();
  const unobservedOutcomes = new Map<
    string,
    {
      frame: unknown;
      index: number;
      nodeId: string;
      commandId: string;
      pushIndex: number;
    }
  >();
  const cleans = new Set<string>();
  const stoppedBackends = new Set<string>();
  const startupReplies = new Map<string, number>();
  const heldAccessTickets = new Set<string>();
  const ticketHolds = new Map<
    string,
    ReturnType<typeof Promise.withResolvers<void>>
  >();
  const activeSockets = new Set<RecoverySocket>();
  const matrixSockets = new Map<string, RecoverySocket>();
  const record = (url: URL, event: Omit<IHostRecoveryEvent, 'worker'>) => {
    const label =
      url.hostname === 'zerospin.qrk.localhost'
        ? (url.pathname.split('/')[2] ?? '')
        : url.hostname;
    let channel = channels.get(label);
    if (channel === undefined) {
      channel = new BroadcastChannel(`zerospin-plan283:${label}`);
      channels.set(label, channel);
      channel.onmessage = message => {
        if (typeof document !== 'undefined') return;
        if (
          label.startsWith('plan283-production-matrix-') &&
          message.data.type === 'matrix-frame'
        ) {
          matrixSockets.get(label)?.matrixFrame(label, message.data.step);
          return;
        }
        if (label.startsWith('plan283-production-stream-')) {
          if (message.data.type === 'interrupt-cache') {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function (value, key) {
              const result = put.call(this, value, key);
              if (String(key).startsWith('command-history:')) {
                IDBObjectStore.prototype.put = put;
                this.transaction.abort();
                record(url, { type: 'cache-aborted' });
              }
              return result;
            };
          }
          for (const socket of activeSockets) {
            if (new URL(socket.url).hostname !== label) continue;
            if (message.data.type === 'drop-socket') socket.close(1006);
          }
          return;
        }
        const control = Schema.decodeUnknownOption(
          Schema.Struct({
            type: Schema.Literals([
              'invalidate',
              'drop-socket',
              'revoke-socket',
              'restore-network',
              'replace-history',
              'hold-tickets',
              'release-tickets',
            ]),
            worker: Schema.Literal(false),
          }),
        )(message.data);
        if (control._tag === 'None') return;
        if (
          control.value.type === 'drop-socket' &&
          label.startsWith('plan283-production-upgrade-')
        ) {
          Object.defineProperty(navigator, 'onLine', {
            value: false,
            configurable: true,
          });
          record(url, { type: 'socket-dropped' });
          for (const socket of activeSockets) {
            if (new URL(socket.url).hostname === label) socket.close();
          }
        } else if (
          control.value.type === 'restore-network' &&
          label.startsWith('plan283-production-upgrade-')
        ) {
          Reflect.deleteProperty(navigator, 'onLine');
          globalThis.dispatchEvent(new Event('online'));
        } else if (control.value.type === 'hold-tickets') {
          if (!ticketHolds.has(label)) {
            ticketHolds.set(label, Promise.withResolvers<void>());
          }
          record(url, { type: 'tickets-held' });
        } else if (control.value.type === 'release-tickets') {
          ticketHolds.get(label)?.resolve();
          ticketHolds.delete(label);
          heldAccessTickets.delete(label);
        } else if (
          control.value.type === 'replace-history' &&
          label.startsWith('plan283-dev-reset-live-')
        ) {
          cleans.add(label);
          stoppedBackends.add(label);
          record(url, { type: 'history-replaced' });
          for (const socket of activeSockets) {
            if (new URL(socket.url).pathname.includes(label)) socket.close();
          }
        } else if (control.value.type === 'revoke-socket') {
          for (const socket of activeSockets) {
            if (new URL(socket.url).hostname === label) {
              socket.close(4003, 'session-access-revoked');
            }
          }
        } else if (
          control.value.type === 'drop-socket' &&
          label.startsWith('plan283-production-access-recovery-')
        ) {
          for (const socket of activeSockets) {
            if (new URL(socket.url).hostname === label) {
              socket.close(1011, 'session-access-unavailable');
            }
          }
        } else if (label.split('-')[2] === 'live') {
          for (const socket of activeSockets) {
            if (new URL(socket.url).hostname === url.hostname) {
              socket.invalidate();
            }
          }
        }
      };
    }
    channel.postMessage({ ...event, worker: typeof document === 'undefined' });
  };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const label =
      url.hostname === 'zerospin.qrk.localhost'
        ? (url.pathname.split('/')[2] ?? '')
        : url.hostname;
    if (label.startsWith('plan283-production-access-http-')) {
      return new Response('session-access-revoked', { status: 403 });
    }
    if (stoppedBackends.delete(label)) {
      // The CLI has stopped its old server and has not bound the replacement listener yet.
      record(url, { type: 'backend-unreachable' });
      throw new TypeError('Failed to fetch');
    }
    if (
      label.startsWith('plan283-production-upgrade-') &&
      (await migrationOffline(url.origin))
    ) {
      throw new TypeError('Failed to fetch');
    }
    return label.startsWith('plan283-')
      ? newHttpBatchRpcResponse(
          request,
          gateway(url, {
            initializeActor: label.includes('-access-open-'),
            accessFailure: async () => {
              if (
                label.startsWith('plan283-production-access-recovery-') &&
                resumes.get(label) === 2 &&
                startupReplies.has(label)
              ) {
                return 'session-access-revoked';
              }
              if (!label.includes('-access-')) return;
              const state = await (
                await caches.open('zerospin-actor-check')
              ).match(url.href);
              return state?.text();
            },
            record: event => record(url, event),
            accessUnavailable: () => {
              if (
                !label.startsWith('plan283-production-access-recovery-') ||
                resumes.get(label) !== 2 ||
                startupReplies.has(label)
              ) {
                return false;
              }
              startupReplies.set(label, 1);
              record(url, { type: 'access-unavailable' });
              return true;
            },
            systemStarting: () => {
              if (
                !label.startsWith('plan283-dev-reset-') ||
                (label.startsWith('plan283-dev-reset-live-') &&
                  !cleans.has(label))
              ) {
                return false;
              }
              const count = startupReplies.get(label) ?? 0;
              if (count >= 2) return false;
              startupReplies.set(label, count + 1);
              record(url, { type: 'system-starting' });
              return true;
            },
            raceRegistration: () => label.startsWith('plan283-dev-reset-live-'),
            historyReplaced: () =>
              !label.startsWith('plan283-dev-reset-live-') || cleans.has(label),
            waitForTicket: async () => {
              const hold = ticketHolds.get(label);
              if (!hold) return;
              if (label.includes('-access-')) {
                // Hold the obsolete response only. A second check can retire and reopen.
                if (heldAccessTickets.has(label)) return;
                heldAccessTickets.add(label);
                record(url, { type: 'answer-held' });
              }
              await hold.promise;
            },
          }),
        )
      : originalFetch(input, init);
  };
  const aggregateHistory = new Map<
    string,
    {
      checkpoint: { aggregateIndex: number; dispositionChainHash: string };
      rows: Map<
        string,
        {
          modelName: string;
          resourceId: string;
          lastIndex: number;
          deleted: boolean;
          resource: string | null;
        }
      >;
      resolutions: Record<string, unknown>[];
    }
  >();
  const viewBinding = 'a'.repeat(64);
  const initialCheckpoint = {
    aggregateIndex: 0,
    dispositionChainHash: '0'.repeat(64),
  };
  class RecoverySocket extends EventTarget implements WebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;
    binaryType: BinaryType = 'blob';
    bufferedAmount = 0;
    extensions = '';
    protocol = '';
    readyState: WebSocket['readyState'] = 0;
    url: string;
    onclose: WebSocket['onclose'] = null;
    onerror: WebSocket['onerror'] = null;
    onmessage: WebSocket['onmessage'] = null;
    onopen: WebSocket['onopen'] = null;
    private rejectResourcePage = false;
    private dropPushPage = false;
    private advanceAfterCapture = false;
    private matrixOriginal: Record<string, unknown> | undefined;
    private lastResume: IHostRecoveryMessage | undefined;

    constructor(url: string | URL, _protocols?: string | string[]) {
      super();
      this.url = String(url);
      activeSockets.add(this);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
        if (
          new URL(url).hostname.startsWith('plan283-production-access-socket-')
        ) {
          return this.close(4003, 'session-access-revoked');
        }
        this.dispatchEvent(
          new MessageEvent('message', {
            data: JSON.stringify({ type: 'ready' }),
          }),
        );
      });
    }

    close(code = 0, reason = '') {
      activeSockets.delete(this);
      if (this.readyState === 3) return;
      this.readyState = 3;
      const url = new URL(this.url);
      if (url.hostname.startsWith('plan283-production-matrix-')) {
        record(url, { type: 'matrix-socket-closed' });
      }
      queueMicrotask(() =>
        this.dispatchEvent(new CloseEvent('close', { code, reason })),
      );
    }

    accept(): void {
      throw new Error(
        'Browser recovery fixture does not accept server WebSockets',
      );
    }

    serializeAttachment(_attachment: unknown): void {
      throw new Error(
        'Browser recovery fixture has no server attachment storage',
      );
    }

    deserializeAttachment(): unknown {
      throw new Error(
        'Browser recovery fixture has no server attachment storage',
      );
    }

    invalidate() {
      if (this.lastResume === undefined || this.readyState !== 1) return;
      const url = new URL(this.url);
      const aggregate = url.pathname.endsWith('/ws-aggregate-session-commands');
      const label =
        url.hostname === 'zerospin.qrk.localhost'
          ? (url.pathname.split('/')[2] ?? '')
          : url.hostname;
      const checkpoint =
        aggregateHistory.get(label)?.checkpoint ?? initialCheckpoint;
      this.rejectResourcePage = true;
      this.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify(
            aggregate
              ? { type: 'recovery-required' }
              : {
                  type: 'recovery-required',
                  serviceIndex: checkpoint.aggregateIndex,
                  dispositionChainHash: checkpoint.dispositionChainHash,
                },
          ),
        }),
      );
    }

    matrixFrame(label: string, step: string) {
      if (step === 'stale') {
        record(new URL(this.url), { type: 'matrix-stale-dispatched' });
      }
      const history = aggregateHistory.get(label);
      if (!history) throw new Error('Expected the matrix attachment');
      const point = (index: number) => ({
        aggregateIndex: index,
        dispositionChainHash: String(index).repeat(64),
      });
      const prior = history.checkpoint;
      let from = prior;
      let through = point(prior.aggregateIndex + 1);
      const empty = { upserted: [], deleted: [] };
      let delta = empty as ReturnType<typeof counterDeliveryFields>['delta'];
      let resolutions: Record<string, unknown>[] = [];
      const counter = (amount: number) =>
        counterDeliveryFields(true, 'cnt_host', amount).delta.upserted[0]!;
      if (step === 'duplicate' || step === 'wrong-node') {
        if (!this.matrixOriginal) {
          throw new Error('Expected a captured original');
        }
        from = initialCheckpoint;
        through = point(1);
        const proof = {
          ...this.matrixOriginal,
          ...through,
          outcome: {
            _tag: 'Failure',
            failure: counterDeliveryFields('conflict', 'cnt_host', 0).failure,
            finalizedAt: '2026-10-27T01:00:00.000Z',
          },
        };
        resolutions = [
          step === 'wrong-node' ? { ...proof, nodeId: 'foreign-node' } : proof,
        ];
      }
      if (step === 'middle' || step === 'overlap') {
        const row = counter(step === 'middle' ? 7 : 0);
        history.rows.set(JSON.stringify([row.modelName, row.id]), {
          modelName: row.modelName,
          resourceId: row.id,
          lastIndex: through.aggregateIndex,
          deleted: false,
          resource: JSON.stringify(row),
        });
        if (step === 'middle') delta = { upserted: [row], deleted: [] };
        else from = point(1);
      }
      if (step === 'interrupt-gap') {
        from = point(prior.aggregateIndex + 1);
        through = point(prior.aggregateIndex + 2);
        const row = counter(7);
        history.rows.set(JSON.stringify([row.modelName, row.id]), {
          modelName: row.modelName,
          resourceId: row.id,
          lastIndex: through.aggregateIndex,
          deleted: false,
          resource: JSON.stringify(row),
        });
        history.checkpoint = through;
        this.dropPushPage = true;
      }
      if (step === 'capture-tail') {
        this.advanceAfterCapture = true;
        this.dispatchEvent(
          new MessageEvent('message', {
            data: JSON.stringify({ type: 'recovery-required' }),
          }),
        );
        return;
      }
      if (step === 'bad-base') {
        from = { ...prior, dispositionChainHash: 'e'.repeat(64) };
      }
      if (step === 'bad-end') {
        from = point(prior.aggregateIndex - 1);
        through = { ...prior, dispositionChainHash: 'f'.repeat(64) };
      }
      if (
        step === 'bad-base' ||
        step === 'bad-end' ||
        step === 'wrong-view' ||
        step === 'stale'
      ) {
        delta = { upserted: [counter(999)], deleted: [] };
      }
      if (step === 'duplicate') history.resolutions.push(...resolutions);
      if (step === 'zero' || step === 'middle' || step === 'overlap') {
        history.checkpoint = through;
      }
      this.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'livePatch',
            from,
            through,
            view: aggregateCheckpointView(
              step === 'wrong-view' ? 'b'.repeat(64) : viewBinding,
              through,
            ),
            delta,
            resolutions,
          }),
        }),
      );
    }

    send(data: string | Blob | ArrayBuffer | ArrayBufferView) {
      const message = Schema.decodeUnknownSync(
        Schema.fromJsonString(HostRecoveryMessageSchema),
      )(String(data));
      const url = new URL(this.url);
      const label =
        url.hostname === 'zerospin.qrk.localhost'
          ? (url.pathname.split('/')[2] ?? '')
          : url.hostname;
      const aggregate = url.pathname.endsWith('/ws-aggregate-session-commands');
      let history = aggregateHistory.get(label);
      if (!history) {
        history = {
          checkpoint: initialCheckpoint,
          rows: new Map(
            (aggregate
              ? (props.aggregateSeed ?? [])
              : counterDeliveryFields(true, 'cnt_shared', 0).delta.upserted
            ).map(row => [
              JSON.stringify([row.modelName, row.id]),
              {
                modelName: row.modelName,
                resourceId: row.id,
                lastIndex: 0,
                deleted: false,
                resource: JSON.stringify(row),
              },
            ]),
          ),
          resolutions: [],
        };
        aggregateHistory.set(label, history);
      }
      const emit = (response: unknown) =>
        queueMicrotask(() => {
          if (this.readyState !== 1) return;
          for (const frame of Array.isArray(response) ? response : [response]) {
            this.dispatchEvent(
              new MessageEvent('message', { data: JSON.stringify(frame) }),
            );
          }
        });
      const serviceHead = () => ({
        serviceIndex: history.checkpoint.aggregateIndex,
        dispositionChainHash: history.checkpoint.dispositionChainHash,
      });
      if (message.type === 'readResourceChanges') {
        if (!aggregate && label.includes('deny-successor-')) {
          return this.close(4003, 'session-access-revoked');
        }
        if (this.rejectResourcePage) {
          this.rejectResourcePage = false;
          emit(
            aggregate
              ? { type: 'recovery-required' }
              : {
                  type: 'recovery-failed',
                  failure: {
                    _tag: 'ZerospinError',
                    code: 'node-checkpoint-conflict',
                    message: 'Checkpoint conflict',
                    status: null,
                    extra: null,
                  },
                },
          );
          return;
        }
        record(url, { type: 'resource-page', nodeId: this.lastResume?.nodeId });
        const after = message.request?.afterIndex;
        const rows = [...history.rows.values()]
          .filter(row => (after == null ? !row.deleted : row.lastIndex > after))
          .sort(
            (left, right) =>
              left.lastIndex - right.lastIndex ||
              left.modelName.localeCompare(right.modelName) ||
              left.resourceId.localeCompare(right.resourceId),
          );
        emit({
          type: 'resourcePage',
          page: {
            checkpoint: aggregate ? history.checkpoint : serviceHead(),
            rows,
            cursor: null,
            view: aggregate
              ? aggregateCheckpointView(viewBinding, history.checkpoint)
              : serviceCheckpointView(viewBinding, serviceHead()) +
                '0'.repeat(64),
          },
        });
        if (this.advanceAfterCapture) {
          this.advanceAfterCapture = false;
          const row = counterDeliveryFields(true, 'cnt_host', 7).delta
            .upserted[0]!;
          const aggregateIndex = history.checkpoint.aggregateIndex + 1;
          history.checkpoint = {
            aggregateIndex,
            dispositionChainHash: String(aggregateIndex).repeat(64),
          };
          history.rows.set(JSON.stringify([row.modelName, row.id]), {
            modelName: row.modelName,
            resourceId: row.id,
            lastIndex: aggregateIndex,
            deleted: false,
            resource: JSON.stringify(row),
          });
        }
        return;
      }
      if (message.type === 'readPushResolutions') {
        if (this.dropPushPage) {
          this.dropPushPage = false;
          record(url, {
            type: 'recovery-page-interrupted',
            nodeId: this.lastResume?.nodeId,
          });
          this.close(1006);
          return;
        }

        record(url, {
          type: 'push-page',
          nodeId: this.lastResume?.nodeId,
          outcomeIndex: message.afterPushIndex,
        });
        const resolutions = history.resolutions.filter(
          row =>
            row.nodeId === this.lastResume?.nodeId &&
            Number(row.pushIndex) > (message.afterPushIndex ?? 0) &&
            Number(row.aggregateIndex ?? row.serviceIndex) <=
              (message.through ?? 0),
        );
        const page = {
          resolutions: resolutions.slice(0, 64),
          through: Math.min(
            message.through ?? 0,
            history.checkpoint.aggregateIndex,
          ),
          hasMore: resolutions.length > 64,
        };
        if (!aggregate) {
          const missing = unobservedOutcomes.get(label);
          if (
            missing &&
            page.resolutions.some(row => row.id === missing.commandId)
          ) {
            record(url, {
              type: 'replayed-outcome',
              nodeId: missing.nodeId,
              outcomeIndex: message.afterPushIndex,
              pushIndex: missing.pushIndex,
              commandId: missing.commandId,
            });
          }
        }
        emit(
          aggregate
            ? { type: 'pushResolutions', ...page }
            : { type: 'pushResolutions', page },
        );
        return;
      }
      if (aggregate && message.type === 'follow') {
        record(url, { type: 'follow', nodeId: this.lastResume?.nodeId });
        const checkpoint = message.checkpoint;
        emit({
          type:
            checkpoint?.aggregateIndex === history.checkpoint.aggregateIndex &&
            checkpoint.dispositionChainHash ===
              history.checkpoint.dispositionChainHash &&
            message.view === aggregateCheckpointView(viewBinding, checkpoint)
              ? 'following'
              : 'recovery-required',
        });
        return;
      }
      let response: unknown;
      if (message.type === 'resume') {
        const count = (resumes.get(label) ?? 0) + 1;
        resumes.set(label, count);
        record(url, {
          type: 'resume',
          ...(message.nodeId === undefined ? {} : { nodeId: message.nodeId }),
        });
        if (label.startsWith('plan283-production-access-replay-')) {
          return this.close(4003, 'session-access-revoked');
        }
        if (label.startsWith('plan283-production-access-interrupted-')) return;
        const mode = label.split('-')[2];
        const reject =
          (new URL(globalThis.location.href).searchParams.get('restart') ===
            'replace' &&
            count <= 1) ||
          (label.startsWith('plan283-production-access-recovery-') &&
            count === 2) ||
          (label.startsWith('plan283-production-live-access-') &&
            count === 2) ||
          mode === 'bounded' ||
          (mode === 'retry' && count <= (aggregate ? 3 : 2)) ||
          (mode === 'preserve' && count === 1) ||
          (!aggregate &&
            label.includes('repair-deny-after-repair-') &&
            count === 1);
        this.lastResume = message;
        if (aggregate) {
          this.rejectResourcePage = reject;
          response = [];
        } else {
          this.rejectResourcePage = reject;
          response = { type: 'recovery-required', ...serviceHead() };
        }
        if (label.startsWith('plan283-production-incomplete-') && aggregate) {
          const field = label.includes('-hash-')
            ? 'dispositionChainHash'
            : label.includes('-outcome-')
              ? 'outcomeIndex'
              : message.serviceIndex === undefined
                ? 'aggregateIndex'
                : 'serviceIndex';
          response = {
            type: 'replay-complete',
            ...(message.serviceIndex === undefined
              ? { aggregateIndex: 0 }
              : { serviceIndex: 0 }),
            dispositionChainHash: '0'.repeat(64),
            outcomeIndex: 0,
            [field]: field === 'dispositionChainHash' ? '1'.repeat(64) : 1,
          };
        }
        const missing = unobservedOutcomes.get(label);
        if (
          missing &&
          missing.nodeId === message.nodeId &&
          message.outcomeIndex !== undefined &&
          message.outcomeIndex < missing.pushIndex
        ) {
          const indexName =
            message.serviceIndex === undefined
              ? 'aggregateIndex'
              : 'serviceIndex';
          response = [
            missing.frame,
            {
              type: 'replay-complete',
              [indexName]: missing.index,
              dispositionChainHash: missing.index
                .toString(16)
                .padStart(64, '0'),
              outcomeIndex: missing.index,
            },
          ];
          record(url, {
            type: 'replayed-outcome',
            nodeId: message.nodeId,
            outcomeIndex: message.outcomeIndex,
            pushIndex: missing.pushIndex,
            commandId: missing.commandId,
          });
        }
      } else {
        if (message.command !== undefined) {
          record(url, {
            type: 'push',
            payload: message.command.payload,
            nodeId: message.command.nodeId,
            pushIndex: message.command.pushIndex,
          });
        }
        if (
          (label.startsWith('plan283-production-team-expiry-') ||
            label.startsWith('plan283-production-lost-')) &&
          resumes.get(label) === 1
        ) {
          return this.close(4001, 'session-access-expired');
        }
        response = reply(message);
        if (
          label.startsWith('plan283-production-refusal-') &&
          Array.isArray(response)
        ) {
          const [admission] = response;
          response = {
            type: admission.type + 'Failed',
            pushIndex: admission.pushIndex,
            failure: {
              _tag: 'ZerospinError',
              code: 'command-admission-grant-invalid',
              message: 'Grant invalid',
              status: null,
              extra: null,
            },
          };
        }
        if (
          label.startsWith('plan283-production-guard-') &&
          Array.isArray(response)
        ) {
          const [, final] = response;
          // A private Actor guard failure can even have the same code as a Session denial.
          const command = final.commands[0];
          command.failure = {
            _tag: 'ZerospinError',
            scope: 'actor',
            code: 'session-access-revoked',
            message: 'Command refused',
            status: null,
            extra: null,
          };
          if (command.outcome !== undefined) {
            command.outcome = {
              _tag: 'Failure',
              failure: command.failure,
              finalizedAt: command.outcome.finalizedAt,
            };
          }
          command.delta = { upserted: [], deleted: [] };
        }
        if (label.startsWith('plan283-production-matrix-')) {
          const admission = Array.isArray(response) ? response[0] : response;
          const { claims, ...original } = JSON.parse(String(data)).command;
          this.matrixOriginal = {
            ...original,
            identity: claims.identity,
            id: admission.admission.id,
          };
          matrixSockets.set(label, this);
        }
        let liveFrame: unknown;
        if (Array.isArray(response)) {
          const final = response.find(frame => frame.type === 'commands')
            ?.commands[0];
          const original = JSON.parse(String(data)).command;
          if (final && original) {
            const { claims, ...push } = original;
            const from = history.checkpoint;
            const through = {
              aggregateIndex: final.aggregateIndex ?? final.serviceIndex,
              dispositionChainHash: final.dispositionChainHash,
            };
            const resolution = {
              ...push,
              id: final.id,
              identity: claims.identity,
              ...(aggregate
                ? { aggregateIndex: final.aggregateIndex }
                : {
                    serviceIndex: final.serviceIndex,
                  }),
              dispositionChainHash: final.dispositionChainHash,
              outcome:
                final.outcome ??
                (final.failure
                  ? {
                      _tag: 'Failure',
                      failure: final.failure,
                      finalizedAt: '2026-10-27T01:00:00.000Z',
                    }
                  : {
                      _tag: 'Success',
                      success: null,
                      finalizedAt: '2026-10-27T01:00:00.000Z',
                    }),
            };
            for (const row of final.delta.upserted) {
              history.rows.set(JSON.stringify([row.modelName, row.id]), {
                modelName: row.modelName,
                resourceId: row.id,
                lastIndex: through.aggregateIndex,
                deleted: false,
                resource: JSON.stringify(row),
              });
            }
            for (const row of final.delta.deleted) {
              history.rows.set(JSON.stringify([row.modelName, row.id]), {
                modelName: row.modelName,
                resourceId: row.id,
                lastIndex: through.aggregateIndex,
                deleted: true,
                resource: null,
              });
            }
            history.checkpoint = through;
            if (
              aggregate ||
              !history.resolutions.some(row => row.id === resolution.id)
            ) {
              history.resolutions.push(resolution);
            }
            liveFrame = aggregate
              ? {
                  type: 'livePatch',
                  from,
                  through,
                  view: aggregateCheckpointView(viewBinding, through),
                  delta: final.delta,
                  resolutions: [resolution],
                }
              : { type: 'recovery-required', ...serviceHead() };
          }
        }
        if (
          (label.startsWith('plan283-production-upgrade-') ||
            label.startsWith('plan283-production-stream-held-') ||
            label.startsWith('plan283-production-lost-')) &&
          message.command &&
          Array.isArray(response)
        ) {
          const [admission, final] = response;
          if (!final || final.type !== 'commands') {
            throw new Error(
              'The fixture server did not finalize its admitted command',
            );
          }
          unobservedOutcomes.set(label, {
            frame: final,
            nodeId: message.command.nodeId,
            pushIndex: message.command.pushIndex,
            commandId: final.commands[0].id,
            index:
              final.commands[0].aggregateIndex ??
              final.commands[0].serviceIndex,
          });
          if (label.startsWith('plan283-production-lost-')) {
            record(url, {
              type: 'admitted',
              commandId: admission.admission.id,
              nodeId: message.command.nodeId,
              pushIndex: message.command.pushIndex,
              payload: message.command.payload,
              role:
                url.searchParams.get('ticket') === 'editor'
                  ? 'editor'
                  : 'reader',
            });
            return this.close(1006);
          }
          response = [admission];
          record(url, {
            type: 'withheld-outcome',
            commandId: final.commands[0].id,
            nodeId: message.command.nodeId,
            pushIndex: message.command.pushIndex,
          });
        }
        if (Array.isArray(response) && liveFrame) {
          response = response.map(frame =>
            frame.type === 'commands' ? liveFrame : frame,
          );
        }
      }
      if (aggregate && message.type === 'resume') {
        const responses = Array.isArray(response) ? response : [response];
        response = responses.filter(
          frame =>
            frame.type !== 'replay-complete' && frame.type !== 'commands',
        );
      }
      emit(response);
    }
  }
  globalThis.WebSocket = new Proxy(RecoverySocket, {
    construct(constructor, args: unknown[]) {
      const url = new URL(String(args[0]));
      const label =
        url.hostname === 'zerospin.qrk.localhost'
          ? (url.pathname.split('/')[2] ?? '')
          : url.hostname;
      return Reflect.construct(
        label.startsWith('plan283-') ? constructor : OriginalWebSocket,
        args,
      );
    },
  });
  return () => {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = OriginalWebSocket;
    for (const hold of ticketHolds.values()) hold.resolve();
    for (const channel of channels.values()) channel.close();
  };
}

/** Observe request realms and retain the existing SharedWorker-only protocol view. */
export function observeHostRecovery(apiUrl: string) {
  const events: IHostRecoveryEvent[] = [];
  const allEvents: IHostRecoveryEvent[] = [];
  const url = new URL(apiUrl);
  const label =
    url.hostname === 'zerospin.qrk.localhost'
      ? (url.pathname.split('/')[2] ?? '')
      : url.hostname;
  const channel = new BroadcastChannel(`zerospin-plan283:${label}`);
  const changed = new Set<() => void>();
  channel.onmessage = event => {
    const entry = Schema.decodeUnknownSync(
      Schema.Struct({
        type: Schema.String,
        worker: Schema.Boolean,
        nodeId: Schema.optional(Schema.NullOr(Schema.String)),
        pushIndex: Schema.optional(Schema.Number),
        payload: Schema.optional(Schema.String),
        role: Schema.optional(Schema.String),
        outcomeIndex: Schema.optional(Schema.Number),
        commandId: Schema.optionalKey(Schema.String),
      }),
    )(event.data);
    allEvents.push(entry);
    if (entry.worker) events.push(entry);
    for (const notify of changed) notify();
  };
  return {
    events,
    allEvents,
    async waitForResumes(minimum: number) {
      // BroadcastChannel may deliver the last resume after initialize settles.
      const count = () =>
        events.filter(event => event.type === 'resume').length;
      await this.waitFor(() => count() >= minimum);
      return count();
    },
    waitFor(predicate: () => boolean, timeoutMs = 10_000) {
      if (predicate()) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          changed.delete(notify);
          reject(
            new Error(
              'Recovery protocol observation did not arrive: ' +
                JSON.stringify(events),
            ),
          );
        }, timeoutMs);
        const notify = () => {
          if (!predicate()) return;
          clearTimeout(timeout);
          changed.delete(notify);
          resolve();
        };
        changed.add(notify);
      });
    },
    close() {
      channel.close();
    },
  };
}

export const previousDevHistory = {
  systemId: 'host-fixture',
  id: '5db721d1-a567-4ff7-8274-0f55a03a16e2',
  replaced: [],
};
const cleanDevHistory = {
  systemId: 'host-fixture',
  id: 'da5f261d-178a-4ef6-bc16-610be66507bc',
  replaced: [previousDevHistory.id],
};

/** Model the receiving Chain checkpoint used by both browser transport fixtures. */
export function hostCommandAssignments(authoredName: string) {
  let lastUuid: string | null = null;
  let lastIndex = 0;
  const latest = new Map<
    string,
    { id: string; index: number; pushIndex: number }
  >();
  return (nodeId: string, pushIndex: number) => {
    const prior = latest.get(nodeId);
    if (prior && pushIndex < prior.pushIndex) return null;
    if (prior?.pushIndex === pushIndex) return prior;
    if (pushIndex !== (prior?.pushIndex ?? 0) + 1) {
      throw new Error('Unexpected gap in fixture Node pushes');
    }
    lastUuid = nextCommandUuidV7(lastUuid, Date.now());
    const assignment = {
      id: `cmd_${authoredName}_${lastUuid}`,
      index: ++lastIndex,
      pushIndex,
    };
    latest.set(nodeId, assignment);
    return assignment;
  };
}

export function waitForHostClose(namespace: string) {
  return navigator.locks.request(
    `${namespace}:lifetime`,
    { mode: 'exclusive', signal: AbortSignal.timeout(10000) },
    () => undefined,
  );
}

export type IHostRegistration = {
  nodeId: string;
  create: boolean;
  developmentHistoryId?: string;
};

type IHostSession = {
  observation: IHostBackendObservation;
  localReset: boolean;
};

export function makeHostHistory() {
  const registered = new Set<string>();
  let current = cleanDevHistory;
  return {
    metadata(session: IHostSession) {
      const { observation, localReset } = session;
      return localReset
        ? {
            developmentHistory: observation.historyReplaced()
              ? current
              : previousDevHistory,
          }
        : {};
    },
    register(session: IHostSession, registration: IHostRegistration) {
      const { observation, localReset } = session;
      const { nodeId, create, developmentHistoryId } = registration;
      // A second clean can win after the successor snapshot but before registration.
      if (
        create &&
        current === cleanDevHistory &&
        observation.raceRegistration() &&
        developmentHistoryId === current.id
      ) {
        current = {
          ...cleanDevHistory,
          id: '0df14e4a-77e3-4c3b-839d-d673d9b6c40a',
          replaced: [...cleanDevHistory.replaced, cleanDevHistory.id],
        };
        registered.clear();
        observation.record({ type: 'registration-raced', nodeId });
      }
      if (
        localReset &&
        observation.historyReplaced() &&
        developmentHistoryId !== current.id
      ) {
        return {
          link: null,
          result: {
            _tag: 'Failure' as const,
            failure: {
              _tag: 'ZerospinError',
              code: 'node-development-history-mismatch',
              message: 'The local System history changed.',
              status: null,
              extra: null,
              cause: null,
            },
          },
        };
      }
      observation.record({
        type: create ? 'register-new' : 'register-existing',
        nodeId,
      });
      if (localReset && create && developmentHistoryId === current.id) {
        registered.add(nodeId);
      }
      return {
        link: null,
        result: {
          _tag: 'Success' as const,
          success: !localReset
            ? 'not-local'
            : !observation.historyReplaced() || registered.has(nodeId)
              ? 'registered'
              : 'missing',
        },
      };
    },
  };
}

export function counterFinalization(scenario: URLSearchParams) {
  return scenario.get('restart') === 'conflict'
    ? 'conflict'
    : scenario.has('finalize');
}

export function counterDeliveryFields(
  finalize: boolean | 'conflict',
  id: string,
  amount: number,
) {
  if (finalize === 'conflict') {
    return {
      commandName: 'createCounter',
      failure: {
        _tag: 'ZerospinError',
        code: 'operation-unique-conflict',
        message: 'The counter already exists.',
        status: null,
        extra: null,
      },
      delta: { upserted: [], deleted: [] },
    };
  }
  return {
    commandName: 'increment',
    failure: null,
    delta: {
      upserted: [
        {
          modelName: 'counter',
          version: 1,
          id,
          amount,
          createdAt: '2026-10-27T00:00:00.000Z',
          updatedAt: '2026-10-27T01:00:00.000Z',
        },
      ],
      deleted: [],
    },
  };
}

export function installAggregateRecoveryBackend(
  finalize: boolean | 'conflict' = false,
  seedCounter = true,
) {
  const history = makeHostHistory();
  let firstSnapshot = true;
  class Session extends RpcTarget {
    constructor(
      readonly claims: typeof definition.claimsSchema.Type,
      readonly environment: 'dev' | 'production',
      readonly observation: IHostBackendObservation,
      readonly localReset: boolean,
    ) {
      super();
    }

    registerNode(input: { args: readonly [IHostRegistration] }) {
      return history.register(this, input.args[0]);
    }

    async getSnapshot(input: { args: readonly [{ nodeId: string }] }) {
      if (!input.args[0].nodeId) {
        throw new Error('Snapshot must bind the producer before resume');
      }
      this.observation.record({
        type: 'snapshot',
        nodeId: input.args[0].nodeId,
      });
      if (this.observation.initializeActor && firstSnapshot) {
        firstSnapshot = false;
        return {
          link: null,
          result: {
            _tag: 'Failure',
            failure: {
              _tag: 'ZerospinError',
              code: 'actor-initializing',
              message: 'Actor is initializing',
              status: 503,
              cause: null,
              extra: null,
            },
          },
        };
      }
      return {
        link: null,
        result: {
          _tag: 'Success',
          success: {
            environment: this.environment,
            ...history.metadata(this),
            aggregateId: this.claims.aggregateId,
            aggregateName: definition.aggregateName,
            aggregateVersion: definition.aggregateVersion,
            actorName: definition.actorName,
            actorVersion: definition.actorVersion,
            sessionName: definition.sessionName,
            claims: this.claims,
            aggregateIndex: 0,
            dispositionChainHash: '0'.repeat(64),
            resolvedThrough: 0,
            resources: [
              {
                modelName: 'counter',
                version: 1,
                id: 'cnt_host',
                amount: 0,
                createdAt: new Date('2026-10-27T00:00:00.000Z'),
                updatedAt: new Date('2026-10-27T00:00:00.000Z'),
              },
            ],
          },
        },
      };
    }

    async createWebSocketTicket() {
      const refusal = await this.observation.accessFailure?.();
      this.observation.record({ type: 'ticket' });
      await this.observation.waitForTicket();
      if (refusal) {
        this.observation.record({ type: refusal });
        return {
          link: null,
          result: {
            _tag: 'Failure',
            failure: {
              _tag: 'ZerospinError',
              code: refusal,
              message: refusal,
              status: null,
              cause: null,
              extra: { identity: this.claims.identity },
            },
          },
        };
      }
      const unavailable = this.observation.accessUnavailable?.();
      if (
        unavailable ||
        (this.localReset && this.observation.systemStarting())
      ) {
        return {
          link: null,
          result: {
            _tag: 'Failure' as const,
            failure: {
              _tag: 'ZerospinError',
              code: unavailable
                ? 'session-access-unavailable'
                : 'node-development-system-starting',
              message: unavailable
                ? 'Access check unavailable.'
                : 'The local development System is starting.',
              status: 503,
              cause: null,
              extra: null,
            },
          },
        };
      }
      return {
        link: null,
        result: {
          _tag: 'Success',
          success: {
            ticket: 'fixture',
            openProof: { signature: 'host-open', expiresAt: null },
            claims: this.claims,
            environment: this.environment,
            ...history.metadata(this),
            aggregateId: this.claims.aggregateId,
          },
        },
      };
    }
  }
  class AuthenticatedActor extends RpcTarget {
    constructor(
      readonly claims: typeof definition.claimsSchema.Type,
      readonly environment: 'dev' | 'production',
      readonly observation: IHostBackendObservation,
      readonly localReset: boolean,
    ) {
      super();
    }

    renewSession(input: { openProof: { signature: string } }) {
      if (input.openProof.signature !== 'host-open') {
        throw new Error('Invalid open proof');
      }
      return this.openSession();
    }

    openSession() {
      return new Session(
        this.claims,
        this.environment,
        this.observation,
        this.localReset,
      );
    }
  }
  class Aggregate extends RpcTarget {
    constructor(
      readonly environment: 'dev' | 'production',
      readonly observation: IHostBackendObservation,
      readonly localReset: boolean,
    ) {
      super();
    }

    authenticate(request: IAggregateAuthenticationRequest) {
      const credentials = Schema.decodeUnknownSync(
        Schema.Struct({ token: Schema.String }),
      )(request.credentials);
      const claims = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            ...definition.claimsSchema.fields,
            // The rejected attachment simulates an extra, unverified alias in a ticket.
            userId: Schema.optionalKey(Schema.String),
          }),
        ),
      )(credentials.token);
      return new AuthenticatedActor(
        claims,
        this.environment,
        this.observation,
        this.localReset,
      );
    }
  }
  class Gateway extends RpcTarget {
    constructor(
      readonly environment: 'dev' | 'production',
      readonly observation: IHostBackendObservation,
      readonly localReset: boolean,
    ) {
      super();
    }

    aggregate() {
      return new Aggregate(this.environment, this.observation, this.localReset);
    }
  }
  const assignmentFor = hostCommandAssignments(definition.aggregateName);
  return installHostRecoveryTransport({
    aggregateSeed: seedCounter
      ? counterDeliveryFields(true, 'cnt_host', 0).delta.upserted
      : [],

    gateway: (url, observation) =>
      new Gateway(
        url.hostname.includes('-dev-') ||
          url.pathname.startsWith('/__zerospin-test__/plan283-dev-reset-')
          ? 'dev'
          : 'production',
        observation,
        url.hostname === 'zerospin.qrk.localhost' &&
          url.pathname.startsWith('/__zerospin-test__/plan283-dev-reset-'),
      ),
    reply(message) {
      if (message.type === 'resume') {
        return {
          type: 'replay-complete',
          aggregateIndex: finalize ? (message.aggregateIndex ?? 0) : 0,
          dispositionChainHash: finalize
            ? message.dispositionChainHash
            : '0'.repeat(64),
          outcomeIndex: finalize ? (message.outcomeIndex ?? 0) : 0,
        };
      }
      const command = message.command;
      if (command === undefined) {
        throw new Error('Fixture push omitted its command');
      }
      const assignment = assignmentFor(command.nodeId, command.pushIndex);
      if (!assignment) {
        return {
          type: 'aggregateCommandAdmission',
          pushIndex: command.pushIndex,
          admission: { _tag: 'AlreadyAdmitted' },
        };
      }
      const { id, index } = assignment;
      const final = {
        id,
        aggregateIndex: index,
        dispositionChainHash: index.toString(16).padStart(64, '0'),
        ...counterDeliveryFields(finalize, 'cnt_host', command.pushIndex),
      };
      return [
        {
          type: 'aggregateCommandAdmission',
          admission: { _tag: 'Admitted', id },
          pushIndex: command.pushIndex,
        },
        ...(finalize
          ? [
              {
                type: 'commands',
                commands: [{ ...final, pushIndex: command.pushIndex }],
              },
            ]
          : []),
      ];
    },
  });
}

/** Seed only a fresh fixture, then damage its schema or retain one original for recovery. */
export async function prepareAggregateRecovery(
  uniqueRunId: string,
  mode:
    | 'preserve'
    | 'fallback'
    | 'unreadable'
    | 'bounded'
    | 'retry'
    | 'live'
    | 'live-reset'
    | 'reset',
  environment: 'dev' | 'production' = 'production',
) {
  if ((mode === 'reset' || mode === 'live-reset') && environment !== 'dev') {
    throw new Error(
      'The reset fixture requires the local development environment',
    );
  }
  const prepared = await prepare(
    uniqueRunId,
    mode === 'reset' || mode === 'live-reset'
      ? `https://zerospin.qrk.localhost/__zerospin-test__/plan283-dev-reset-${mode === 'live-reset' ? 'live-' : ''}${uniqueRunId}`
      : `https://plan283-${environment}-${mode}-${uniqueRunId}.invalid`,
  );
  const lease = makeNodeNamespaceLease(prepared.namespace);
  await lease.ready;
  const nodeDefinition = await makeAggregateNodeDefinition(
    prepared.request,
    prepared.claims,
    prepared.aggregateId,
  );
  const execution = await openAggregateNodeExecution(
    { sessionDefinition: definition },
    nodeDefinition,
  );
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  let node: AggregateNode | undefined;
  try {
    storage = await openWaSqliteNodeStorage({
      namespace: prepared.namespace,
      sqliteWasmUrl,
      create: false,
    });
    node = new AggregateNode(
      storage.db,
      nodeDefinition,
      execution.view,
      definition,
    );
    await node.initializeConnectedStorage(false);
    await node.setPushPaused(false);
    await node.accept(input(prepared));
    if (mode === 'reset' || mode === 'unreadable' || mode === 'fallback') {
      makeStagedCommandJournal({
        prefix: 'aggregate',
        identityKey: prepared.key + '.0',
        nodeId: prepared.nodeId,
        decode: Schema.decodeUnknownSync(AggregateNodeCommandSchema),
      }).write(input(prepared, 2));
    }
    if (mode === 'fallback') {
      await storage.db.run(sql`PRAGMA user_version = 2147483646`);
    }
    if (mode === 'reset' || mode === 'live-reset') {
      await aggregateSessionDiscovery.remember(
        prepared.request,
        prepared.claims,
        prepared.aggregateId,
        prepared.revision,
        0,
        previousDevHistory,
      );
    }
    if (mode === 'reset' || mode === 'unreadable') {
      // The disposable catalog is unreadable even to ordinary SQLite queries.
      await storage.db.run(sql`PRAGMA writable_schema = ON`);
      await storage.db.run(
        sql`UPDATE sqlite_master SET sql = 'CREATE TABLE counter (' WHERE name = 'counter'`,
      );
      await storage.db.run(sql`PRAGMA schema_version = 2147483646`);
      await storage.db.run(sql`PRAGMA writable_schema = OFF`);
    }
  } finally {
    await closeNodeStorageOwner({
      ...(node === undefined ? {} : { node }),
      runtime: { dispose: execution.close },
      ...(storage === undefined ? {} : { storage }),
      namespace: lease,
    });
  }
  return prepared;
}

/** Simulate an unreadable old copy and a backend restart while the public session still owns the Node. */
async function cleanLiveHost(
  prepared: { namespace: string; request: { apiUrl: string } },
  wasm: string,
) {
  const url = new URL(prepared.request.apiUrl);
  const label = url.pathname.split('/')[2];
  if (
    url.hostname !== 'zerospin.qrk.localhost' ||
    !label?.startsWith('plan283-dev-reset-live-')
  ) {
    throw new Error('Live clean requires an isolated development fixture');
  }
  const storage = await openWaSqliteNodeStorage({
    namespace: prepared.namespace,
    sqliteWasmUrl: wasm,
    create: false,
  });
  try {
    await storage.db.run(sql`PRAGMA writable_schema = ON`);
    await storage.db.run(
      sql`UPDATE sqlite_master SET sql = 'CREATE TABLE counter (' WHERE name = 'counter'`,
    );
    await storage.db.run(sql`PRAGMA schema_version = 2147483646`);
    await storage.db.run(sql`PRAGMA writable_schema = OFF`);
    const readable = await storage.db.values(sql`SELECT * FROM counter`).then(
      () => true,
      () => false,
    );
    if (readable) {
      throw new Error('The live fixture still permits normal reads');
    }
  } finally {
    await storage.close();
  }
  const channel = new BroadcastChannel(`zerospin-plan283:${label}`);
  channel.postMessage({ type: 'replace-history', worker: false });
  channel.close();
}
/** Exercise an unreadable old file, a real socket reconnect, and one command through the same public session. */
export async function verifyLiveHostClean(props: {
  prepared: { namespace: string; nodeId: string; request: { apiUrl: string } };
  wasm: string;
  observed: ReturnType<typeof observeHostRecovery>;
  read(): { nodeId: string | undefined; amount: number | undefined };
  subscribe(notify: () => void): () => void;
  stage(): boolean;
}) {
  const { prepared, observed } = props;
  const oldNodeId = prepared.nodeId;
  if (props.read().nodeId !== oldNodeId) {
    throw new Error('The live owner changed before the clean');
  }
  await observed.waitFor(() =>
    observed.events.some(
      event =>
        event.type === 'push' &&
        event.nodeId === oldNodeId &&
        event.pushIndex === 1,
    ),
  );
  await cleanLiveHost(prepared, props.wasm);
  // Socket close, one unreachable backend and two startup responses each schedule a 3 s retry.
  await observed.waitFor(
    () =>
      observed.events.some(
        event => event.type === 'resume' && event.nodeId !== oldNodeId,
      ),
    20_000,
  );
  await new Promise<void>((resolve, reject) => {
    const check = () => {
      const id = props.read().nodeId;
      if (id === undefined || id === oldNodeId) return;
      unsubscribe();
      clearTimeout(timeout);
      resolve();
    };
    const unsubscribe = props.subscribe(check);
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error('The replacement was not published to the open tab'));
    }, 10000);
    check();
  });
  const { nodeId, amount } = props.read();
  if (nodeId === undefined || nodeId === oldNodeId || amount !== 0) {
    throw new Error('The open session did not switch to its clean baseline');
  }
  if (!props.stage()) {
    throw new Error('The open session cannot stage a new command');
  }
  await observed.waitFor(() =>
    observed.events.some(
      event =>
        event.type === 'push' &&
        event.nodeId === nodeId &&
        event.pushIndex === 1,
    ),
  );
  if (
    observed.events.filter(event => event.type === 'backend-unreachable')
      .length !== 1
  ) {
    throw new Error(
      'The live owner did not reauthenticate after the backend listener returned',
    );
  }
  if (
    observed.events.filter(event => event.type === 'system-starting').length !==
    2
  ) {
    throw new Error(
      'The live owner did not wait through both readiness responses',
    );
  }
  const raced = observed.events.findIndex(
    event => event.type === 'registration-raced',
  );
  if (
    raced === -1 ||
    !observed.events
      .slice(raced + 1)
      .some(
        event => event.type === 'resource-page' && event.nodeId === nodeId,
      ) ||
    !observed.events
      .slice(raced + 1)
      .some(event => event.type === 'register-new' && event.nodeId === nodeId)
  ) {
    throw new Error(
      'A clean during registration did not reauthenticate before registering the final producer',
    );
  }
  const pivot = observed.events.findIndex(
    event => event.type === 'history-replaced',
  );
  if (
    pivot < 0 ||
    observed.events
      .slice(pivot)
      .some(
        event =>
          (event.type === 'push' &&
            event.nodeId === oldNodeId &&
            event.pushIndex === 1) ||
          (event.type === 'register-new' && event.nodeId === oldNodeId),
      )
  ) {
    throw new Error(
      'The open session resubmitted its old command after the clean',
    );
  }
  return {
    mode: 'live-reset',
    originalNodeId: oldNodeId,
    nodeId,
    protocol: observed.events,
  };
}
/** Ask only an opt-in live fixture's active SharedWorker socket to reject its current checkpoint. */
export function invalidateHostRecovery(apiUrl: string) {
  const url = new URL(apiUrl);
  if (
    !url.hostname.startsWith('plan283-') ||
    url.hostname.split('-')[2] !== 'live'
  ) {
    throw new Error(
      'Live invalidation requires a disposable plan283 live fixture origin',
    );
  }
  const channel = new BroadcastChannel(`zerospin-plan283:${url.hostname}`);
  channel.postMessage({ type: 'invalidate', worker: false });
  channel.close();
}

/** Pause only the disposable origin's authenticated snapshot responses in its real SharedWorker. */
export function setHostTicketsHeld(apiUrl: string, held: boolean) {
  const url = new URL(apiUrl);
  if (!url.hostname.startsWith('plan283-')) {
    throw new Error('Snapshot controls require a disposable backend origin');
  }
  const channel = new BroadcastChannel(`zerospin-plan283:${url.hostname}`);
  channel.postMessage({
    type: held ? 'hold-tickets' : 'release-tickets',
    worker: false,
  });
  channel.close();
}

/** Wait for the real namespace lease queue rather than a timing guess. */
export async function waitForHostNamespaceWait(namespace: string) {
  const deadline = performance.now() + 10000;
  while (performance.now() < deadline) {
    const locks = await navigator.locks.query();
    if (
      locks.pending?.some(
        lock =>
          lock.name === `${namespace}:lifetime` && lock.mode === 'exclusive',
      )
    ) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(
    'Identity namespace acquisition did not wait for its prior owner',
  );
}

/** Exercise real standalone replacement only in a newly created disposable namespace. */
export async function verifyStandaloneResetNotice(
  runId: string,
  workerUrl: string,
  failReplacement = false,
) {
  if (!/^plan287-[a-zA-Z0-9-]+$/.test(runId)) {
    throw new Error('Standalone recovery fixture requires a unique plan287 ID');
  }
  const path = `/${runId}`;
  const identity = { userId: 'guest' };
  const claims = {
    aggregateId: runId,
    identity,
    identityBindings: {},
    projection: {},
    claims: {},
  };
  const key = await standaloneStorageKey(standaloneDefinition, path);
  const namespace = `/zerospin/standalone/${key}`;
  if ((await indexedDB.databases()).some(db => db.name === namespace)) {
    throw new Error(
      'Standalone recovery fixture refuses an existing namespace',
    );
  }
  const seed: typeof counter.resourceJsonCodec.Type = {
    modelName: 'counter',
    version: 1,
    id: 'cnt_host',
    amount: 7,
    createdAt: new Date('2026-11-02T00:00:00.000Z'),
    updatedAt: new Date('2026-11-02T00:00:00.000Z'),
  };
  const lease = makeNodeNamespaceLease(namespace);
  await lease.ready;
  let storage = await openWaSqliteNodeStorage({
    namespace,
    sqliteWasmUrl,
    create: true,
  });
  const runtime = makeStandaloneWorkerRuntime({
    sessionKey: key,
    execution: { sessionDefinition: standaloneDefinition },
    ownership: lease.ready,
    openStorage: async () => storage,
  });
  try {
    await runtime.attach({
      sessionName: standaloneDefinition.sessionName,
      pattern: path,
      path,
      claims,
      resources: [Schema.encodeSync(counter.resourceJsonCodec)(seed)],
    });
    await runtime.stop();
    await runtime.closeStorage();
    // Reopen after owner cleanup so corruption cannot race retained Node work.
    storage = await openWaSqliteNodeStorage({
      namespace,
      sqliteWasmUrl,
      create: false,
    });
    await storage.db
      .update(aggregateNodeMetadata)
      .set({ dispositionChainHash: 'broken' });
    if (failReplacement) {
      await storage.db.run(sql`CREATE TRIGGER standalone_reset_fixture_failure
        BEFORE INSERT ON nodeMetadata BEGIN
          SELECT RAISE(ABORT, 'standalone fixture replacement refused');
        END`);
    }
    await storage.close();
    storage = await openWaSqliteNodeStorage({
      namespace,
      sqliteWasmUrl,
      create: false,
    });
    const retained = await storage.db
      .select()
      .from(aggregateNodeMetadata)
      .limit(2);
    if (
      retained.length !== 1 ||
      retained[0]?.aggregateId !== runId ||
      retained[0]?.dispositionChainHash !== 'broken'
    ) {
      throw new Error('Standalone fixture corruption was not persisted');
    }
    let unreadable = false;
    try {
      await readAggregateNodeMetadata(storage.db);
    } catch (error) {
      if (
        !isZerospinError(error) ||
        error.code !== 'node-execution-checkpoint-invalid'
      ) {
        throw error;
      }
      unreadable = true;
    }
    if (!unreadable) {
      throw new Error('Standalone fixture retained state remained readable');
    }
  } finally {
    await closeNodeStorageOwner({
      connections: { close: runtime.stop },
      node: { close: runtime.closeStorage },
      storage,
      namespace: lease,
    });
  }

  const session = makeStandaloneAggregateSession({
    definition: standaloneDefinition,
    sharedWorkerUrl: workerUrl,
    aggregateId: runId,
    identity,
    backupPath: RoutePattern.parse(path),
    resources: { counter: [seed] },
    discardUnrestorable: true,
  });
  const notices: { code: string; message: string; status: string }[] = [];
  const received = Promise.withResolvers<void>();
  const unsubscribe = session.store.subscribe((state, previous) => {
    if (
      state.failure !== null &&
      state.failure !== previous.failure &&
      state.status !== 'failed'
    ) {
      notices.push({
        code: state.failure.code,
        message: state.failure.message,
        status: state.status,
      });
      received.resolve();
    }
  });
  try {
    if (failReplacement) {
      let rejected = false;
      try {
        await session.initialize();
      } catch {
        rejected = true;
      }
      if (!rejected || session.store.getState().status !== 'failed') {
        throw new Error(
          'A failed standalone replacement did not stay terminal',
        );
      }
      if (notices.length !== 0) {
        throw new Error('Failed standalone replacement reported reset success');
      }
      return { failedReplacement: true, status: 'failed', notices };
    }
    await session.initialize();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        received.promise,
        new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () =>
              reject(new Error('Standalone reset notice was not delivered')),
            5000,
          );
        }),
      ]);
    } finally {
      if (deadline !== undefined) clearTimeout(deadline);
    }
    if (
      notices.length !== 1 ||
      notices[0]?.code !== 'standalone-state-reset' ||
      notices[0]?.message !==
        'Your saved local document could not be restored and was reset to its initial state.' ||
      session.store.getState().status !== 'ready'
    ) {
      throw new Error(
        'Standalone reset notice changed code, message, or readiness',
      );
    }
    const initialized = session.store.getState().initialized;
    if (initialized === null) {
      throw new Error('Standalone replica did not initialize');
    }
    const table = makeDrizzleSchemaFromTable(counter.table);
    const row = initialized.db.select().from(table).get();
    if (row?.amount !== 7) {
      throw new Error('Standalone replacement lost its seed');
    }
    const staged = stageAggregateSessionCommand({
      session,
      contractName: 'increment',
      payload: {},
    });
    if (
      staged._tag !== 'Success' ||
      staged.success.stagingOutcome.result !== 8
    ) {
      throw new Error('Standalone replacement did not remain usable');
    }
    return {
      failedReplacement: false,
      status: 'ready',
      notices,
      stagedAmount: 8,
    };
  } finally {
    unsubscribe();
    await session.dispose();
  }
}

type IMigrationHost = {
  retain(): Promise<unknown>;
  snapshot(): Promise<{
    state: { synchronization: string };
    pushIndex: number;
    outcomeIndex: number;
    metadata: {
      nodeId: string;
      pushPaused: boolean;
      admittedThroughPushIndex: number;
    };
    commandCoverage: readonly {
      nodeId: string | null;
      pushIndex: number | null;
      resolution: unknown;
    }[];
  }>;
  setPushPaused(paused: boolean): Promise<unknown>;
  close(): Promise<void>;
};

/** Open the same database from separately built worker releases; each release supplies its own normal attachment. */
export async function verifyBrowserStorageUpgrade(props: {
  prepared: { nodeId: string; namespace: string; request: { apiUrl: string } };
  old(): Promise<IMigrationHost>;
  current(): Promise<IMigrationHost>;
  inspect(): ReturnType<typeof inspect>;
}) {
  const { prepared } = props;
  const backend = new URL(prepared.request.apiUrl).origin;
  const offline = await caches.open('zerospin-test-offline');
  const observed = observeHostRecovery(backend);
  let old: IMigrationHost | undefined;
  let current: IMigrationHost | undefined;
  try {
    await offline.put(backend, new Response('offline'));
    old = await props.old();
    await old.setPushPaused(true);
    await old.retain();
    const written = await old.snapshot();
    if (
      written.pushIndex !== 1 ||
      written.metadata.admittedThroughPushIndex !== 0
    ) {
      throw new Error('The first release did not retain its pending command');
    }
    await old.close();
    old = undefined;
    const before = await props.inspect();
    const beforeMigration = observed.events.length;
    old = await props.old();
    const next = props.current();
    void next.catch(() => undefined);
    await waitForHostNamespaceWait(prepared.namespace);
    await old.close();
    old = undefined;
    current = await next;
    const pending = await current.snapshot();
    if (
      pending.pushIndex !== 1 ||
      pending.outcomeIndex !== 0 ||
      pending.metadata.nodeId !== prepared.nodeId ||
      !pending.metadata.pushPaused ||
      pending.commandCoverage[0]?.nodeId !== prepared.nodeId ||
      pending.commandCoverage[0]?.resolution !== null
    ) {
      throw new Error(
        'Offline migration changed the producer or its pending original',
      );
    }
    await current.close();
    current = undefined;
    const migrated = await props.inspect();
    if (
      Number(migrated.version[0]?.[0]) <= Number(before.version[0]?.[0]) ||
      migrated.ledger.length <= before.ledger.length ||
      JSON.stringify(migrated.schema) === JSON.stringify(before.schema) ||
      JSON.stringify(migrated.commands) !== JSON.stringify(before.commands) ||
      JSON.stringify(migrated.metadata) !== JSON.stringify(before.metadata) ||
      observed.events
        .slice(beforeMigration)
        .some(event => event.type === 'push' || event.type === 'resume')
    ) {
      throw new Error(
        'Migration must install its declared schema and preserve every queued byte offline',
      );
    }

    const error = await props.old().then(
      attachment => {
        old = attachment;
        throw new Error('Older worker opened a newer database');
      },
      cause => cause as unknown,
    );
    if (
      Schema.decodeUnknownOption(
        Schema.Struct({ code: Schema.Literal('node-storage-upgrade-newer') }),
      )(error)._tag === 'None'
    ) {
      throw error;
    }
    if (JSON.stringify(await props.inspect()) !== JSON.stringify(migrated)) {
      throw new Error('Returning older worker changed the migrated database');
    }
    await offline.delete(backend);
    current = await props.current();
    await current.setPushPaused(false);
    await observed.waitFor(() =>
      observed.events.some(event => event.type === 'withheld-outcome'),
    );
    // The server finalized the original but the first socket delivered only its admission.
    const admissionDeadline = performance.now() + 10000;
    while ((await current.snapshot()).metadata.admittedThroughPushIndex !== 1) {
      if (performance.now() > admissionDeadline) {
        throw new Error('The original admission did not arrive');
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    if ((await current.snapshot()).outcomeIndex !== 0) {
      throw new Error('The supposedly missed outcome was delivered');
    }
    const channel = new BroadcastChannel(
      `zerospin-plan283:${new URL(backend).hostname}`,
    );
    channel.postMessage({ type: 'drop-socket', worker: false });
    await observed.waitFor(() =>
      observed.events.some(event => event.type === 'socket-dropped'),
    );
    const disconnectDeadline = performance.now() + 10000;
    while ((await current.snapshot()).state.synchronization !== 'offline') {
      if (performance.now() > disconnectDeadline) {
        throw new Error('Socket disconnection was not observed');
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    channel.postMessage({ type: 'restore-network', worker: false });
    channel.close();
    const deadline = performance.now() + 15000;
    for (;;) {
      const snapshot = await current.snapshot();
      if (snapshot.outcomeIndex === 1) {
        const original = snapshot.commandCoverage[0];
        const pushes = observed.events.filter(event => event.type === 'push');
        if (
          snapshot.metadata.nodeId !== prepared.nodeId ||
          snapshot.pushIndex !== 1 ||
          snapshot.metadata.admittedThroughPushIndex !== 1 ||
          original?.pushIndex !== 1 ||
          original.nodeId !== prepared.nodeId ||
          original.resolution === null ||
          observed.events.filter(event => event.type === 'replayed-outcome')
            .length !== 1 ||
          pushes.length !== 1 ||
          pushes[0]?.nodeId !== prepared.nodeId ||
          pushes[0].pushIndex !== 1
        ) {
          throw new Error(
            'Reconnect did not settle exactly the original command',
          );
        }
        return {
          nodeId: prepared.nodeId,
          before: before.version,
          after: migrated.version,
          pushes: pushes.length,
          outcome: snapshot.outcomeIndex,
        };
      }
      if (performance.now() > deadline) {
        throw new Error(
          'Reconnect did not recover the original outcome: ' +
            JSON.stringify(observed.events),
        );
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  } finally {
    await current?.close();
    await old?.close();
    await offline.delete(backend);
    observed.close();
  }
}

// Use the same offline interval for the tab's admission and the worker's fetches.
export async function migrationOffline(apiUrl: string) {
  const offline = await caches.open('zerospin-test-offline');
  return (await offline.match(new URL(apiUrl).origin)) !== undefined;
}

export async function connectAggregateMigrationHost(
  prepared: IAggregateHostPrepared,
  workerUrl: string,
): Promise<IMigrationHost> {
  const owner = await connect(prepared, workerUrl, {
    ...prepared.attachment,
    offline: await migrationOffline(prepared.request.apiUrl),
  });
  return {
    retain: () => owner.retain(),
    snapshot: () => owner.api.snapshot({ pendingCommands: [input(prepared)] }),
    setPushPaused: (pushPaused: boolean) =>
      owner.api.setPushPaused({ pushPaused }),
    close: owner.close,
  };
}
