import { it } from '@effect/vitest';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import {
  ServiceSocketServerMessageSchema,
  type IServiceSocketServerMessage,
} from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import type { IActorGatewayRpc } from '@zerospin/core/systemApi/IActorGatewayRpc';
import { newSyncRpcSession } from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import { makeZerospinError } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { makeActorApi, makeSystemApi } from '@zerospin/sdk/server';
import { makeDrizzleSchemaFromTable, primitives } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';

import type { GatewayApi } from '../../src/GatewayApi/GatewayApi.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { validateServiceSessionLock } from '../../src/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.ts';
import { getServiceActorChain } from '../../src/ServiceActorChain/getServiceActorChain.ts';
import { ServiceActorVersionArchive } from '../../src/ServiceActorVersionArchive/ServiceActorVersionArchive.ts';
import { serviceActorVersionArchiveNameUtils } from '../../src/ServiceActorVersionArchive/serviceActorVersionArchiveName.ts';
import type { IServiceConnectionState } from '../../src/ServiceActorVersionChain/connectionState.ts';
import { disposeConnection } from '../../src/ServiceActorVersionChain/disposeConnection.ts';
import { installConnection } from '../../src/ServiceActorVersionChain/installConnection.ts';
import { reconcileConnectionLocks } from '../../src/ServiceActorVersionChain/reconcileConnectionLocks.ts';
import { ServiceActorVersionChain } from '../../src/ServiceActorVersionChain/ServiceActorVersionChain.ts';
import { serviceActorVersionChainNameUtils } from '../../src/ServiceActorVersionChain/serviceActorVersionChainName.ts';
import { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import { getServiceChain } from '../../src/ServiceChain/getServiceChain.ts';
import { genesisDispositionChainHash } from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import * as workerConfiguration from '../../src/workerConfiguration/workerConfiguration.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';
import { reservationNoteV1 } from '../service-queries/reservationNoteV1.ts';

import type {
  ActorConnectionTestSystemRepo,
  HistoricalActorConnectionTestChain,
} from './actorConnectionTestWorkers.ts';
import { reservationsV1 } from './reservationsV1.ts';
import { reservationsV2 } from './reservationsV2.ts';
import config, { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      CONNECTIONS_SYSTEM: Fetcher;
      ACTOR_CONNECTION_TEST_SYSTEM_REPO: DurableObjectNamespace<ActorConnectionTestSystemRepo>;
      HISTORICAL_ACTOR_CONNECTION_CHAIN: DurableObjectNamespace<HistoricalActorConnectionTestChain>;
      BUCKET: R2Bucket;
    }
  }
}

const release = { serviceName: 'reservations', serviceVersion: 1 };
const actorIdentity = { actorName: 'capabilityViewer', actorVersion: 1 };
const key = {
  systemId: getInstanceSystemId(),
  ...release,
  ...actorIdentity,
  projection: { userId: 'rsv_selected' },
};
const claims = {
  identity: { userId: 'rsv_selected' },
  claims: { role: 'reader' },
};
const locks = ([1, 2] as const).map(version => {
  const actor =
    system.services.reservations.releases[version].actors.capabilityViewer;
  return makeServiceSessionLock({
    identity: actor.authentication.identity,
    kind: 'service',
    serviceName: key.serviceName,
    serviceVersion: version,
    actorName: key.actorName,
    actorVersion: version,
    sessionName: 'viewer',
    claimsSchema: actor.claimsSchema,
    contracts: { probeCapability: actor.contracts.probeCapability },
    models: { reservation },
    modelNames: ['reservation'],
  });
});
const lock = locks[0]!;
const secondLock = locks[1]!;
const emptyLock = { ...lock, contracts: {}, models: {} };
const viewer = {
  ...release,
  ...actorIdentity,
  claims,
  sessionName: 'viewer',
  nodeId: 'node_capability',
};
const genesis = {
  serviceIndex: 0,
  dispositionChainHash: genesisDispositionChainHash(),
};
const resume = {
  type: 'resume',
  nodeId: viewer.nodeId,
  outcomeIndex: 0,
  ...genesis,
};
const snapshotRequest: { args: [{ nodeId: null }]; traceContext: null } = {
  args: [{ nodeId: null }],
  traceContext: null,
};
const spec = makeSystemSpec({ system });
const admissionLock = 'x-zerospin-service-session-lock';
const admissionClaims = 'x-zerospin-claims';
const headers = {
  Upgrade: 'websocket',
  'x-zerospin-service-name': key.serviceName,
  'x-zerospin-service-version': '1',
  'x-zerospin-session-name': 'viewer',
  [admissionLock]: JSON.stringify(lock),
  [admissionClaims]: JSON.stringify(claims),
  'x-zerospin-producer': JSON.stringify('node_capability'),
};
type IJoinedSocket = {
  socket: WebSocket;
  frames: IServiceSocketServerMessage[];
  closeCode?: number;
  closeReason?: string;
};
const sockets: WebSocket[] = [];
const decodeFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(ServiceSocketServerMessageSchema),
);

function observe({ webSocket: socket }: Response) {
  if (!socket) throw new Error('Expected an Actor WebSocket');
  const state: IJoinedSocket = { socket, frames: [] };
  socket.addEventListener('message', event => {
    state.frames.push(decodeFrame(event.data, { onExcessProperty: 'error' }));
  });
  socket.addEventListener('close', event => {
    state.closeCode = event.code;
    state.closeReason = event.reason;
  });
  socket.accept();
  sockets.push(socket);
  return state;
}

async function openSocket(id: string, overrides: Record<string, string> = {}) {
  return observe(
    await chain.fetch(`https://actor/socket?_pk=${id}`, {
      headers: { ...headers, ...overrides },
    }),
  );
}
const resources = makeDrizzleSchemaFromTable(reservation.table);

async function readTickets() {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await systemRepo.getRepoTableRows({ tableName: 'sessionWebSocketTickets' });
  if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
  return result.success.rows;
}
let chain: ReturnType<typeof env.SERVICE_ACTOR_VERSION_CHAIN.getByName>;
let source: ReturnType<typeof env.SERVICE_CHAIN.getByName>;
let systemRepo: ReturnType<
  typeof env.ACTOR_CONNECTION_TEST_SYSTEM_REPO.getByName
>;
let repo: ReturnType<typeof env.SERVICE_ACTOR_VERSION_REPO.getByName>;
const repoName = Effect.runSync(
  serviceActorVersionRepoNameUtils.makeName({
    ...key,
    identity: claims.identity,
  }),
);

function readLocks() {
  return runInDurableObject(chain, ({ db, schema }) =>
    db
      .select()
      .from(schema.connectionLocks)
      .orderBy(schema.connectionLocks.connectionId)
      .all(),
  );
}
beforeEach(async () => {
  await reset();
  chain = env.SERVICE_ACTOR_VERSION_CHAIN.getByName(
    Effect.runSync(serviceActorVersionChainNameUtils.makeName(key)),
  );
  source = Effect.runSync(
    getServiceChain({
      key: { systemId: key.systemId, serviceName: key.serviceName },
    }),
  );
  systemRepo = env.ACTOR_CONNECTION_TEST_SYSTEM_REPO.getByName('system');
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  expect((await catalog.initialize()).result._tag).toBe('Success');
  repo = env.SERVICE_ACTOR_VERSION_REPO.getByName(repoName);
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  await runDurableObjectAlarm(repo);
  await expect
    .poll(async () => (await repo.getInitializationStatus()).result)
    .toEqual({
      _tag: 'Success',
      success: { status: 'ready' },
    });
});
afterEach(async () => {
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN) socket.close();
  }
  sockets.length = 0;
  vi.restoreAllMocks();
  await reset();
});

const url = 'https://system.test';
function routeServiceHttp() {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) =>
      env.CONNECTIONS_SYSTEM.fetch(input, init),
    );
}

it('exposes only credential bindings and rejects asserted facts locally', async () => {
  const http = routeServiceHttp();
  const service = makeActorApi({ url }).getServiceApi(reservationsV1);
  // @ts-expect-error Only the trusted API grants System commands.
  expect(service.actors.system).toBeUndefined();
  // @ts-expect-error Only the trusted API grants privileged reads.
  expect(service.queries).toBeUndefined();
  const forged = { credentials: { token: 'reader' as const }, ...claims };
  // @ts-expect-error Verified facts cannot be asserted even through a prebuilt value.
  const actor = service.actors.capabilityViewer(forged);
  expect(
    await Effect.runPromise(Effect.flip(actor.probeCapability({}))),
  ).toMatchObject({
    code: 'authentication-credentials-invalid',
  });
  expect(http).not.toHaveBeenCalled();
});

it('skips the Session initializer on a granted Service call and rechecks access on reuse', async () => {
  const http = routeServiceHttp();
  const api = makeActorApi({ url });
  const reservations = api.getServiceApi(reservationsV2);
  const actor = reservations.actors.capabilityViewer({
    credentials: { token: 'reader' },
  });
  const create = actor.createReservation({
    reservationId: 'rsv_selected',
    expiresAt: -1,
  });
  expect(http).not.toHaveBeenCalled();
  const outcome = await Effect.runPromise(create);
  expect(outcome.result._tag).toBe('Success');
  const { result } = await source.getServiceCommand({ serviceIndex: 1 });
  if (result._tag === 'Failure' || !result.success) {
    expect.fail('Missing Service command');
  }
  expect(result.success).toMatchObject({
    serviceName: 'reservations',
    serviceVersion: 2,
    actorName: 'capabilityViewer',
    actorVersion: 2,
    kind: 'actor',
    origin: 'direct',
    commandName: 'createReservation',
    contractVersion: 1,
  });
  expect(result.success).toHaveProperty('claims', claims);
  expect(
    await source.getRepoTableRows({ tableName: 'nodeProducers' }),
  ).toMatchObject({ result: { _tag: 'Success', success: { rows: [] } } });
  for (const field of ['credentials', 'sessionName', 'nodeId', 'pushIndex']) {
    expect(result.success).not.toHaveProperty(field);
  }
  expect(
    await Effect.runPromise(Effect.flip(actor.probeCapability({}))),
  ).toMatchObject({
    code: 'session-access-revoked',
  });
  expect(http).toHaveBeenCalledTimes(2);
  expect((await source.getServiceCommand({ serviceIndex: 2 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
});

it('runs that initializer when the same Service Actor opens a fresh Session', async () => {
  routeServiceHttp();
  using gateway = newSyncRpcSession<GatewayApi>(url);
  const service = gateway.service({
    publishableKey: 'pk_dev',
    systemName: system.name,
    name: 'reservations',
    version: 2,
  });
  const access = service.admit({
    actorName: 'capabilityViewer',
    actorVersion: 2,
    credentials: { token: 'reader' },
  });
  const session = access.authorize({
    sessionName: secondLock.sessionName,
    serviceSessionLock: secondLock,
  });
  const ticket = await session.createWebSocketTicket({
    args: [{ serviceVersion: 2 }],
    traceContext: null,
  });
  if (ticket.result._tag === 'Failure') {
    expect.fail(
      ticket.result.failure.code + ' ' + ticket.result.failure.message,
    );
  }
  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      origin: 'system',
      actorName: 'system',
      commandName: 'createReservation',
      contractVersion: 1,
    },
  });
});

it('refuses an ungranted command without running the provisioning initializer', async () => {
  routeServiceHttp();
  using gateway = newSyncRpcSession<IActorGatewayRpc>(url);
  const reply = await gateway.executeServiceActorCommand({
    args: [
      {
        ...release,
        kind: 'actor',
        actorName: 'authenticatedViewer',
        actorVersion: 1,
        credentials: { token: 'provision' },
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_authenticated',
          expiresAt: 1,
        }),
      },
    ],
    traceContext: null,
  });
  expect(reply.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });
  expect((await source.getServiceCommand({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
});

it.each([
  ['asserted identity', { identity: claims.identity }],
  ['asserted facts', { claims }],
  ['System Actor', { actorName: 'system' }],
  ['privileged query', { query: 'countReservations' }],
  ['forged origin', { origin: 'system' }],
  ['asserted facts beside the arguments', {}, { claims }],
] as const)(
  'refuses %s on the credential-only Service RPC before admission',
  async (...[_, forged, envelope]) => {
    routeServiceHttp();
    using gateway = newSyncRpcSession<IActorGatewayRpc>(url);
    const command = {
      ...release,
      ...actorIdentity,
      kind: 'actor' as const,
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_selected', expiresAt: 1 }),
      credentials: { token: 'reader' },
      ...forged,
    };
    const reply = await gateway.executeServiceActorCommand({
      args: [command],
      traceContext: null,
      ...envelope,
    });
    expect(reply.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-actor-command-invalid' },
    });
    expect(
      (await source.getServiceCommand({ serviceIndex: 1 })).result,
    ).toEqual({
      _tag: 'Success',
      success: null,
    });
  },
);

// Invoke the System Worker API in the release's isolate with the serving spec.
function serviceApi() {
  vi.spyOn(workerConfiguration, 'readExecutingSystemSpec').mockReturnValue(
    spec,
  );
  return new ServiceApi({ systemName: system.name, ...release });
}

it('holds a Service session snapshot through its history reply and refuses another read on the issued handle after retirement', async () => {
  const api = serviceApi();
  const access = await api.admit({
    actorName: key.actorName,
    actorVersion: key.actorVersion,
    credentials: { token: 'reader' },
  });
  const session = await access.authorize({
    sessionName: lock.sessionName,
    serviceSessionLock: lock,
  });
  const catalog = env.SYSTEM_REPO.getByName('system');
  const durableObjectId =
    env.SERVICE_ACTOR_VERSION_REPO.idFromName(repoName).toString();
  const historyReply = Promise.withResolvers<void>();
  const getResolvedThrough =
    ServiceActorVersionChain.prototype.getResolvedThrough;
  const history = vi
    .spyOn(ServiceActorVersionChain.prototype, 'getResolvedThrough')
    .mockImplementationOnce(
      async function (this: ServiceActorVersionChain, request) {
        const reply = await getResolvedThrough.call(this, request);
        await historyReply.promise;
        return reply;
      },
    );
  const snapshot = session.getSnapshot(snapshotRequest);
  try {
    await expect.poll(() => history.mock.calls.length).toBe(1);
    expect((await catalog.retireRelease(release)).result).toMatchObject({
      _tag: 'Success',
      success: {
        status: 'blocked',
        blockers: [
          {
            status: 'active',
            release,
            repoName,
            durableObjectId,
            repoType: 'ServiceActorVersionRepo',
            reads: [{ method: 'getSnapshot', count: 1 }],
          },
        ],
      },
    });
  } finally {
    historyReply.resolve();
  }
  expect((await snapshot).result).toMatchObject({
    _tag: 'Success',
    success: { serviceIndex: 0, resources: [] },
  });
  expect((await catalog.retireRelease(release)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release },
  });
  expect((await session.getSnapshot(snapshotRequest)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
});

it('delivers initializing before a pending status read and retries through a fresh socket after transport failure', async () => {
  const interruptStatusRead = Promise.withResolvers<void>();
  const interrupted = vi
    .spyOn(ServiceActorVersionRepo.prototype, 'getInitializationStatus')
    .mockImplementationOnce(async () => {
      await interruptStatusRead.promise;
      throw new Error('Interrupted actor Repo status read');
    });
  const state = observe(
    await chain.fetch('https://actor/socket?_pk=waiting', { headers }),
  );
  try {
    await expect.poll(() => state.frames).toEqual([{ type: 'initializing' }]);
    await expect.poll(() => interrupted.mock.calls.length).toBe(1);
  } finally {
    interruptStatusRead.resolve();
  }
  await expect.poll(() => state.closeCode).toBe(1011);
  interrupted.mockRestore();
  const next = observe(
    await chain.fetch('https://actor/socket?_pk=reopened', { headers }),
  );
  await expect
    .poll(() => next.frames)
    .toEqual([{ type: 'initializing' }, { type: 'ready' }]);
});

it.each([
  {
    reason: 'node-producer-not-registered',
    nodeId: viewer.nodeId,
    local: true,
  },
  { reason: 'node-identity-mismatch', nodeId: 'node_other', local: false },
])(
  'refuses resume for $reason before replay',
  async ({ reason, nodeId, local }) => {
    const previous = env.ZEROSPIN_LOCAL_DEVELOPMENT;
    if (local) env.ZEROSPIN_LOCAL_DEVELOPMENT = 'true';
    try {
      const state = await openSocket('resume');
      await expect.poll(() => state.frames.at(-1)?.type).toBe('ready');
      state.socket.send(JSON.stringify({ ...resume, nodeId }));
      await expect.poll(() => state.closeCode).toBe(4003);
      expect(state.frames.slice(2)).toEqual([
        { type: 'state-required', reason },
      ]);
      expect(await readLocks()).toEqual([]);
    } finally {
      if (previous === undefined) delete env.ZEROSPIN_LOCAL_DEVELOPMENT;
      else env.ZEROSPIN_LOCAL_DEVELOPMENT = previous;
    }
  },
);

it.each([
  {
    serviceIndex: 0,
    dispositionChainHash: 'f'.repeat(64),
    retained: resume.dispositionChainHash,
  },
  {
    serviceIndex: 1,
    dispositionChainHash: resume.dispositionChainHash,
    retained: null,
  },
])(
  'rejects a conflicting checkpoint at $serviceIndex before replay',
  async ({ retained, ...requested }) => {
    const state = await openSocket('checkpoint');
    await expect.poll(() => state.frames.at(-1)?.type).toBe('ready');
    state.socket.send(JSON.stringify({ ...resume, ...requested }));
    await expect.poll(() => state.closeCode).toBe(4003);
    expect(state.frames.slice(2)).toEqual([
      {
        type: 'state-required',
        reason: 'checkpoint-conflict',
        requested,
        retainedDispositionChainHash: retained,
        current: genesis,
      },
    ]);
    expect(await readLocks()).toEqual([]);
  },
);

it('keeps the same Service push retryable while application access is pending', async () => {
  const live = await openSocket('pending_live');
  await expect.poll(() => live.frames.at(-1)?.type).toBe('ready');
  live.socket.send(JSON.stringify(resume));
  await expect.poll(() => live.frames.at(-1)?.type).toBe('replay-complete');
  const pending = vi
    .spyOn(ServiceVersionRepo.prototype, 'checkSessionAccess')
    .mockResolvedValue(
      await Effect.runPromise(
        makeWorkerRpcEnvelope(makeZerospinError('owner-release-not-ready')),
      ),
    );
  const push = JSON.stringify({
    type: 'pushServiceCommand',
    command: {
      ...viewer,
      kind: 'actor',
      sessionId: 'sesn_writer',
      sessionIndex: 1,
      pushIndex: 1,
      commandName: 'probeCapability',
      contractVersion: 1,
      payload: '{}',
    },
  });
  live.socket.send(push);
  const joining = await openSocket('pending_join');
  for (const socket of [joining, live]) {
    await expect.poll(() => socket.closeCode).toBe(1011);
    expect(socket.closeReason).toBe('session-access-unavailable');
  }
  expect(live.frames.at(-1)?.type).toBe('replay-complete');
  expect(joining.frames).toEqual([]);
  expect(await readLocks()).toEqual([]);
  expect((await source.getServiceCommand({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  pending.mockRestore();
  const retry = await openSocket('retry');
  await expect.poll(() => retry.frames.at(-1)?.type).toBe('ready');
  retry.socket.send(JSON.stringify(resume));
  await expect.poll(() => retry.frames.at(-1)?.type).toBe('replay-complete');
  retry.socket.send(push);
  await expect
    .poll(() =>
      retry.frames.find(frame => frame.type === 'serviceCommandAdmission'),
    )
    .toMatchObject({
      admission: { _tag: 'Admitted' },
      pushIndex: 1,
    });
});

it('withholds protected Service operations, fresh admissions and live frames after revocation', async () => {
  const access = await serviceApi().admit({
    ...actorIdentity,
    credentials: { token: 'reader' },
  });
  const session = await access.authorize({
    sessionName: 'viewer',
    serviceSessionLock: lock,
  });
  const live = await openSocket('revoked_live');
  const waiting = await openSocket('revoked_resume');
  for (const socket of [live, waiting]) {
    await expect.poll(() => socket.frames.at(-1)?.type).toBe('ready');
  }
  live.socket.send(JSON.stringify(resume));
  await expect.poll(() => live.frames.at(-1)?.type).toBe('replay-complete');
  const revoked = await source.executeDirectCommand({
    command: {
      ...release,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: claims.identity.userId,
        expiresAt: -1,
      }),
    },
  });
  expect(revoked.result).toMatchObject({
    _tag: 'Success',
    success: { result: { _tag: 'Success' } },
  });
  const denied = {
    _tag: 'Failure',
    failure: { code: 'session-access-revoked' },
  };
  const reopening = await access.authorize({
    sessionName: 'viewer',
    serviceSessionLock: lock,
  });
  const { result } = await reopening.createWebSocketTicket({
    args: [{ serviceVersion: 1 }],
    traceContext: null,
  });
  expect(result).toMatchObject(denied);
  if (result._tag === 'Failure') {
    expect(result.failure.extra).toEqual({ identity: claims.identity });
  }
  expect(
    (
      await session.createWebSocketTicket({
        args: [{ serviceVersion: 1 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject(denied);
  expect(await readTickets()).toEqual([]);
  expect((await session.getSnapshot(snapshotRequest)).result).toMatchObject(
    denied,
  );
  expect(
    (
      await session.getBrowserCommands({
        args: [{ serviceVersion: 1, afterServiceIndex: 0 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject(denied);
  expect(
    (
      await source.registerNode({
        nodeId: viewer.nodeId,
        serviceVersion: 1,
        sessionName: 'viewer',
        ...actorIdentity,
        claims,
        create: true,
      })
    ).result,
  ).toMatchObject(denied);
  const command = {
    ...viewer,
    kind: 'actor' as const,
    commandName: 'probeCapability',
    contractVersion: 1,
    sessionId: 'sesn_writer' as const,
    sessionIndex: 1,
    pushIndex: 1,
    payload: '{}',
  };
  expect(
    (await source.admitFromServiceNode({ commands: [command] })).result,
  ).toMatchObject(denied);
  expect(
    (
      await source.admitDirectCommand({
        command: {
          ...release,
          kind: 'actor',
          origin: 'direct',
          ...actorIdentity,
          claims,
          commandName: 'probeCapability',
          contractVersion: 1,
          payload: '{}',
        },
      })
    ).result,
  ).toMatchObject(denied);
  expect((await source.getServiceCommand({ serviceIndex: 2 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  waiting.socket.send(JSON.stringify(resume));
  const joining = await openSocket('revoked_join');
  for (const socket of [waiting, live, joining]) {
    await expect.poll(() => socket.closeCode).toBe(4003);
    expect(socket.closeReason).toBe('session-access-revoked');
    expect(delivered(socket)).toEqual([]);
  }
});

it('replays a Service command published between ready and resume before the first socket push', async () => {
  const { socket, frames } = observe(
    await chain.fetch('https://actor/socket', { headers }),
  );
  await expect.poll(() => frames.at(-1)?.type).toBe('ready');
  const { result } = await runInDurableObject(repo, instance =>
    instance.getSnapshot({
      serviceSessionLock: lock,
      claims,
      sessionName: 'viewer',
      nodeId: null,
    }),
  );
  if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
  const { serviceIndex, dispositionChainHash, resolvedThrough } =
    result.success;
  expect(serviceIndex).toBe(0);

  const admitted = await source.admitDirectCommand({
    command: {
      ...release,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: claims.identity.userId,
        expiresAt: 60_000,
      }),
    },
  });
  if (admitted.result._tag !== 'Success') {
    expect.fail(JSON.stringify(admitted));
  }
  const concurrentId = admitted.result.success.id;
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(async () => (await chain.getCheckpoint()).result)
    .toMatchObject({ _tag: 'Success', success: { serviceIndex: 1 } });
  expect(frames.map(frame => frame.type)).toEqual(['initializing', 'ready']);
  socket.send(
    JSON.stringify({
      ...resume,
      serviceIndex,
      dispositionChainHash,
      outcomeIndex: resolvedThrough,
    }),
  );
  await expect
    .poll(() => frames.slice(2))
    .toMatchObject([
      {
        type: 'commands',
        commands: [
          {
            id: concurrentId,
            serviceIndex: 1,
            delta: { upserted: [{ id: claims.identity.userId }] },
          },
        ],
      },
      { type: 'replay-complete', serviceIndex: 1, outcomeIndex: 0 },
    ]);
  socket.send(
    JSON.stringify({
      type: 'pushServiceCommand',
      command: {
        ...viewer,
        claims: { ...claims, claims: { role: 'stale' } },
        kind: 'actor',
        sessionId: 'sesn_writer',
        sessionIndex: 1,
        pushIndex: 1,
        commandName: 'probeCapability',
        contractVersion: 1,
        payload: '{}',
      },
    }),
  );
  await expect
    .poll(() => frames.find(frame => frame.type === 'serviceCommandAdmission'))
    .toEqual({
      type: 'serviceCommandAdmission',
      admission: {
        _tag: 'Admitted',
        id: expect.stringMatching(/^cmd_reservations_/),
      },
      pushIndex: 1,
    });
  expect(
    (await source.getServiceCommand({ serviceIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { origin: 'session', claims },
  });
});

const authenticatedActor = {
  actorName: 'authenticatedViewer',
  actorVersion: 1,
};
const authenticatedClaims = {
  identity: { userId: 'rsv_authenticated' },
  claims: { role: 'reader' },
};
const authenticatedKey = {
  ...key,
  ...authenticatedActor,
  projection: authenticatedClaims.identity,
};
const authenticatedLock = makeServiceSessionLock({
  identity: makeIdentity({ userId: primitives.text() }),
  kind: 'service',
  ...release,
  ...authenticatedActor,
  sessionName: 'authenticated',
  claimsSchema:
    system.services.reservations.releases[1].actors.authenticatedViewer
      .claimsSchema,
  contracts: {},
  models: { reservationNote: reservationNoteV1 },
  modelNames: ['reservationNote'],
});
const authenticatedSession = {
  sessionName: authenticatedLock.sessionName,
  serviceSessionLock: authenticatedLock,
};
const authenticatedViewer = {
  ...release,
  ...authenticatedActor,
  sessionName: authenticatedLock.sessionName,
  claims: authenticatedClaims,
};

it.each([
  {
    request: { credentials: { token: 'refused' } },
    code: 'service-authentication-failed',
  },
  {
    request: {
      credentials: { token: 'reader', reservationId: 'rsv_untrusted' },
    },
    code: 'authentication-credentials-invalid',
  },
  {
    request: { credentials: { token: 'invalid-result' } },
    code: 'identity-result-invalid',
  },
  {
    request: { claims: authenticatedClaims },
    code: 'service-identity-arguments-invalid',
  },
])(
  'denies ticket issuance before forwarding on $code',
  async ({ request, code }) => {
    const api = serviceApi();
    const fetch = vi.spyOn(ServiceActorVersionChain.prototype, 'fetch');
    // Exercise the RPC decoder with the same untyped values a remote caller can send.
    const access = await Reflect.apply(api.admit, api, [
      { ...authenticatedActor, ...request },
    ]);
    const session = await access.authorize(authenticatedSession);
    const ticket = await session.createWebSocketTicket({
      args: [{ serviceVersion: 1 }],
      traceContext: null,
    });
    expect(ticket.result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(fetch).not.toHaveBeenCalled();
    expect(await readTickets()).toEqual([]);
  },
);

it('withholds the ticket when the Service System grant returns a failure', async () => {
  const access = await serviceApi().admit({
    ...authenticatedActor,
    credentials: { token: 'failed-provision' },
  });
  const session = await access.authorize(authenticatedSession);
  expect(
    (
      await session.createWebSocketTicket({
        args: [{ serviceVersion: 1 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-initialization-failed' },
  });
  expect(await readTickets()).toEqual([]);
  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      origin: 'system',
      outcome: {
        result: {
          _tag: 'Failure',
          failure: { code: 'reservation-create-refused' },
        },
      },
    },
  });
});

it('provisions a read-only Service Session through the exact System grant on fresh open', async () => {
  const access = await serviceApi().admit({
    ...authenticatedActor,
    credentials: { token: 'provision' },
  });
  const session = await access.authorize(authenticatedSession);
  const issued = await session.createWebSocketTicket({
    args: [{ serviceVersion: 1 }],
    traceContext: null,
  });
  if (issued.result._tag !== 'Success') {
    expect.fail(JSON.stringify(issued.result));
  }
  const { openProof, claims: expectedClaims } = issued.result.success;
  const untimed = await serviceApi().admit({
    ...authenticatedActor,
    credentials: { token: 'reader' },
  });
  const dropped = await untimed.authorize({
    ...authenticatedSession,
    expectedClaims,
    openProof,
  });
  expect(
    (
      await dropped.createWebSocketTicket({
        args: [{ serviceVersion: 1 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-expired' },
  });
  const forged = await access.authorize({
    ...authenticatedSession,
    expectedClaims,
    openProof: { ...openProof, signature: 'invalid' },
  });
  expect(
    (
      await forged.createWebSocketTicket({
        args: [{ serviceVersion: 1 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-claims-mismatch' },
  });
  const renewed = await access.authorize({
    ...authenticatedSession,
    expectedClaims,
    openProof,
  });
  const next = await renewed.createWebSocketTicket({
    args: [{ serviceVersion: 1 }],
    traceContext: null,
  });
  expect(next.result._tag).toBe('Success');
  expect((await source.getServiceCommand({ serviceIndex: 2 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      origin: 'system',
      actorName: 'system',
      actorVersion: 1,
      commandName: 'createReservation',
      contractVersion: 1,
    },
  });
});

it('authenticates a notes-only Service Session and restores its socket without the reservation model', async () => {
  const api = serviceApi();
  const fetch = vi.spyOn(ServiceActorVersionChain.prototype, 'fetch');
  const access = await api.admit({
    ...authenticatedActor,
    credentials: { token: 'reader' },
  });
  const session = await access.authorize(authenticatedSession);
  const issued = await session.createWebSocketTicket({
    args: [{ serviceVersion: 1 }],
    traceContext: null,
  });
  if (issued.result._tag !== 'Success') {
    expect.fail('Expected a session ticket');
  }
  expect(issued.result.success.claims).toEqual({
    identity: authenticatedClaims.identity,
    identityBindings: {},
  });
  const tickets = await readTickets();
  expect(tickets).toHaveLength(1);
  expect(
    JSON.parse(Schema.decodeUnknownSync(Schema.String)(tickets[0]?.admission)),
  ).toEqual({
    kind: 'serviceActor',
    projection: authenticatedKey.projection,
    nodeId: null,
    serviceName: key.serviceName,
    serviceVersion: 1,
    claims: authenticatedClaims,
    serviceSessionLock: authenticatedLock,
  });

  const request = new Request(
    `https://system/ws-service-session-commands?ticket=${issued.result.success.ticket}`,
    {
      headers: {
        Upgrade: 'websocket',
        'x-client-request': 'preserved',
        'x-zerospin-service-name': 'forged',
        'x-zerospin-service-version': '2',
        'x-zerospin-session-name': 'forged',
        'x-zerospin-claims': JSON.stringify({ role: 'writer' }),
        'x-zerospin-producer': JSON.stringify('node_forged'),
        'x-zerospin-service-session-lock': '{}',
        'x-zerospin-origin': JSON.stringify({ kind: 'system' }),
        'X-Zerospin-Untrusted': 'removed',
      },
    },
  );
  const response = await systemRepo.fetch(request);
  expect(response.status).toBe(101);
  const connection = observe(response);
  const authenticatedRepo = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(
      serviceActorVersionRepoNameUtils.makeName({
        ...authenticatedKey,
        identity: authenticatedClaims.identity,
      }),
    ),
  );
  await expect.poll(() => connection.frames[0]?.type).toBe('initializing');
  await runDurableObjectAlarm(authenticatedRepo);
  await expect.poll(() => connection.frames.at(-1)?.type).toBe('ready');
  expect((await session.getSnapshot(snapshotRequest)).result).toMatchObject({
    _tag: 'Success',
    success: {
      ...authenticatedViewer,
      claims: issued.result.success.claims,
      serviceIndex: 0,
      resources: [],
    },
  });
  expect(fetch.mock.contexts[0]).toMatchObject({ key: authenticatedKey });
  const forwarded = fetch.mock.calls[0]![0];
  expect(forwarded.url).toBe('https://system/ws-service-session-commands');
  const { [admissionLock]: encodedLock, ...forwardedHeaders } =
    Object.fromEntries(forwarded.headers);
  expect(JSON.parse(encodedLock!)).toEqual(authenticatedLock);
  expect(forwardedHeaders).toEqual({
    upgrade: 'websocket',
    'x-client-request': 'preserved',
    'x-zerospin-service-name': key.serviceName,
    'x-zerospin-service-version': '1',
    'x-zerospin-session-name': authenticatedLock.sessionName,
    [admissionClaims]: JSON.stringify(authenticatedClaims),
    'x-zerospin-producer': 'null',
  });
  const authenticatedChain = env.SERVICE_ACTOR_VERSION_CHAIN.getByName(
    Effect.runSync(
      serviceActorVersionChainNameUtils.makeName(authenticatedKey),
    ),
  );
  expect(
    await runInDurableObject(authenticatedChain, instance =>
      Array.from(
        instance.getConnections<IServiceConnectionState>(),
        connected => connected.state,
      ),
    ),
  ).toEqual([
    { ...authenticatedViewer, phase: 'awaiting-resume', issuedNodeId: null },
  ]);
  await evictDurableObject(authenticatedChain, { webSockets: 'hibernate' });
  connection.socket.send(
    JSON.stringify({ ...resume, nodeId: 'node_authenticated' }),
  );
  await expect
    .poll(() => connection.frames.at(-1)?.type)
    .toBe('replay-complete');
  expect(await readTickets()).toEqual([]);
  expect((await systemRepo.fetch(request)).status).toBe(401);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('checks startup spec and development history when reopening or reusing a Service session', async () => {
  const access = await serviceApi().admit({
    ...actorIdentity,
    credentials: { token: 'reader' },
  });
  const selected = { sessionName: lock.sessionName, serviceSessionLock: lock };
  const session = await access.authorize(selected);
  expect((await session.getSnapshot(snapshotRequest)).result._tag).toBe(
    'Success',
  );
  const previousLocal = env.ZEROSPIN_LOCAL_DEVELOPMENT;
  const previousHistory = env.ZEROSPIN_DEV_HISTORY;
  const previousHash = env.ZEROSPIN_DEV_STARTUP_SPEC_HASH;
  const retiredHistoryId = crypto.randomUUID();
  const developmentHistory = {
    systemId: key.systemId,
    id: crypto.randomUUID(),
    replaced: [retiredHistoryId],
  };
  env.ZEROSPIN_LOCAL_DEVELOPMENT = 'true';
  env.ZEROSPIN_DEV_HISTORY = JSON.stringify({
    systemName: system.name,
    id: developmentHistory.id,
    replaced: developmentHistory.replaced,
  });
  try {
    env.ZEROSPIN_DEV_STARTUP_SPEC_HASH = spec.hash;
    await systemRepo.clearAcceptedDevelopmentSpec();
    env.ZEROSPIN_DEV_STARTUP_SPEC_HASH = '0'.repeat(64);
    const changed = await access.authorize(selected);
    expect((await changed.getSnapshot(snapshotRequest)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'zerospin-dev-system-spec-changed' },
    });
    env.ZEROSPIN_DEV_STARTUP_SPEC_HASH = spec.hash;
    const starting = await access.authorize(selected);
    expect((await starting.getSnapshot(snapshotRequest)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'node-development-system-starting', status: 503 },
    });
    expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const ready = await access.authorize(selected);
    for (const handle of [ready, session]) {
      expect((await handle.getSnapshot(snapshotRequest)).result).toMatchObject({
        _tag: 'Success',
        success: { developmentHistory },
      });
    }
    const nodeId = 'node_after_clean';
    const stale = await session.registerNode({
      args: [{ nodeId, create: true, developmentHistoryId: retiredHistoryId }],
      traceContext: null,
    });
    expect(stale.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'node-development-history-mismatch' },
    });
    for (const [create, success] of [
      [false, 'missing'],
      [true, 'registered'],
    ] as const) {
      const reply = await session.registerNode({
        args: [{ nodeId, create, developmentHistoryId: developmentHistory.id }],
        traceContext: null,
      });
      expect(reply.result).toEqual({ _tag: 'Success', success });
    }
  } finally {
    if (previousLocal === undefined) delete env.ZEROSPIN_LOCAL_DEVELOPMENT;
    else env.ZEROSPIN_LOCAL_DEVELOPMENT = previousLocal;
    if (previousHash === undefined) delete env.ZEROSPIN_DEV_STARTUP_SPEC_HASH;
    else env.ZEROSPIN_DEV_STARTUP_SPEC_HASH = previousHash;
    if (previousHistory === undefined) delete env.ZEROSPIN_DEV_HISTORY;
    else env.ZEROSPIN_DEV_HISTORY = previousHistory;
  }
});

const wsPath = '/ws-service-session-commands';
const admission = {
  kind: 'serviceActor' as const,
  projection: key.projection,
  nodeId: null,
  ...release,
  claims,
  serviceSessionLock: lock,
};

it.each([
  { name: 'wrong path', path: '/not-a-socket', status: 404 },
  // A WebSocket upgrade reaches a Durable Object as GET.
  { name: 'wrong method', method: 'POST', upgrade: 'none', status: 404 },
  { name: 'missing upgrade', upgrade: 'none', status: 426 },
  { name: 'duplicate ticket', query: '&ticket=', status: 400 },
  { name: 'extra parameter', query: '&untrusted=1', status: 400 },
  { name: 'wrong family', path: '/ws-aggregate-session-commands', status: 401 },
  { name: 'invalid ticket', query: '!', status: 400 },
])(
  'preserves the admission on a rejected socket route: $name',
  async ({
    path = wsPath,
    method = 'GET',
    upgrade = 'websocket',
    query = '',
    status,
  }) => {
    const fetch = vi.spyOn(ServiceActorVersionChain.prototype, 'fetch');
    const issued = await systemRepo.createSessionWebSocketTicket({ admission });
    if (issued.result._tag !== 'Success') {
      expect.fail('Expected a session ticket');
    }
    const ticket = issued.result.success;
    const before = await readTickets();
    expect(before).toHaveLength(1);
    const request = new Request(
      `https://system${path}?ticket=${ticket}${query}${query === '&ticket=' ? ticket : ''}`,
      { method, headers: { Upgrade: upgrade } },
    );
    expect((await systemRepo.fetch(request)).status).toBe(status);
    expect(await readTickets()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each([
  {
    status: 409,
    upgrade: async () => new Response('Upgrade unavailable', { status: 409 }),
  },
  {
    status: 500,
    upgrade: async () => {
      throw new Error('Actor fetch unavailable');
    },
  },
])(
  'burns a ticket before downstream upgrade failure $status',
  async ({ status, upgrade }) => {
    const issued = await systemRepo.createSessionWebSocketTicket({ admission });
    if (issued.result._tag !== 'Success') {
      expect.fail('Expected a session ticket');
    }
    const ticket = issued.result.success;
    const request = new Request(`https://system${wsPath}?ticket=${ticket}`, {
      headers: { Upgrade: 'websocket' },
    });
    const fetch = vi
      .spyOn(ServiceActorVersionChain.prototype, 'fetch')
      .mockImplementationOnce(upgrade);
    expect((await systemRepo.fetch(request)).status).toBe(status);
    expect(await readTickets()).toEqual([]);
    expect((await systemRepo.fetch(request)).status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it.each([
  ['service name', 'x-zerospin-service-name', 'another-service'],
  ['service version', 'x-zerospin-service-version', '2'],
  ['session name', 'x-zerospin-session-name', 'another'],
  [
    'Actor name',
    admissionLock,
    JSON.stringify({ ...lock, actorName: 'authenticatedViewer' }),
  ],
  [
    'Actor version',
    admissionLock,
    JSON.stringify({ ...lock, actorVersion: 2 }),
  ],
  ['excess lock field', admissionLock, JSON.stringify({ ...lock, extra: 1 })],
  ['required model', admissionLock, JSON.stringify({ ...lock, models: {} })],
  [
    'contract version',
    admissionLock,
    JSON.stringify({ ...lock, contracts: secondLock.contracts }),
  ],
  [
    'user ID',
    admissionClaims,
    JSON.stringify({ ...claims, identity: { userId: 'rsv_other' } }),
  ],
  [
    'claim type',
    admissionClaims,
    JSON.stringify({ ...claims, claims: { role: 1 } }),
  ],
  ['excess claim', admissionClaims, JSON.stringify({ ...claims, extra: 1 })],
  ['empty producer', 'x-zerospin-producer', '""'],
])(
  'rejects an invalid %s without installing a socket',
  async (_, header, value) => {
    const state = observe(
      await chain.fetch('https://actor/socket?_pk=rejected', {
        headers: { ...headers, [header]: value },
      }),
    );
    await expect.poll(() => state.closeCode).toBe(4004);
    expect(state.frames).toEqual([]);
    expect(await readLocks()).toEqual([]);
    expect(
      await runInDurableObject(chain, instance =>
        Array.from(instance.getConnections(), connection => connection.id),
      ),
    ).toEqual([]);
  },
);

it('closes the socket when inserting the connection lock fails', async () => {
  await runInDurableObject(chain, ({ db }) => {
    db.run(
      sql`CREATE TRIGGER reject_connection BEFORE INSERT ON connectionLocks BEGIN SELECT RAISE(ABORT, 'connection-installation-unavailable'); END`,
    );
  });
  const state = observe(
    await chain.fetch('https://actor/socket?_pk=rejected', { headers }),
  );
  await expect.poll(() => state.closeCode).toBe(1011);
  expect(state.frames).toEqual([]);
  expect(await readLocks()).toEqual([]);
  expect(
    await runInDurableObject(chain, instance =>
      Array.from(instance.getConnections(), connection => connection.id),
    ),
  ).toEqual([]);
});

const secondContract = secondLock.contracts.probeCapability!;
it.each([
  { name: 'historical contract', contracts: lock.contracts },
  { name: 'missing dependency', models: {} },
  {
    name: 'wrong model version',
    models: { reservation: { ...lock.models.reservation!, version: 99 } },
  },
  { name: 'unknown model', models: { other: lock.models.reservation! } },
  {
    name: 'unknown contract version',
    contracts: { probeCapability: { ...secondContract, version: 99 } },
  },
  {
    name: 'unknown contract',
    contracts: { unrelated: { ...secondContract, commandName: 'unrelated' } },
  },
  { name: 'session name', sessionName: 'other' },
])(
  'rejects the second release lock for $name',
  async ({ name, ...changed }) => {
    const invalidLock = { ...secondLock, ...changed };
    const exit = await config.managedRuntime.runPromise(
      validateServiceSessionLock({
        serviceName: key.serviceName,
        serviceVersion: 2,
        sessionName: 'viewer',
        serviceSessionLock: invalidLock,
      }).pipe(Effect.exit),
    );
    expect(exit, name).toMatchObject({
      _tag: 'Failure',
      cause: {
        reasons: [{ error: { code: 'service-session-lock-unsupported' } }],
      },
    });
  },
);

it.each([
  ['nodeId', { nodeId: 'node_other' }],
  ['serviceName', { serviceName: 'other' }],
  ['serviceVersion', { serviceVersion: 2 }],
  ['actorName', { actorName: 'authenticatedViewer' }],
  ['actorVersion', { actorVersion: 2 }],
  ['sessionName', { sessionName: 'other' }],
  ['identity', { claims: { ...claims, identity: { userId: 'two' } } }],
  ['commandName', { commandName: 'createReservation' }],
  ['contractVersion', { contractVersion: 2 }],
] as const)(
  'rejects a mismatched %s before notifying ServiceChain',
  async (_, change) => {
    const { socket, frames } = observe(
      await chain.fetch('https://actor/socket', { headers }),
    );
    await expect.poll(() => frames.at(-1)?.type).toBe('ready');
    socket.send(JSON.stringify(resume));
    await expect.poll(() => frames.at(-1)?.type).toBe('replay-complete');
    const command = {
      ...viewer,
      kind: 'actor',
      commandName: 'probeCapability',
      contractVersion: 1,
      payload: '{}',
      sessionId: 'sesn_writer',
      sessionIndex: 1,
      pushIndex: 1,
      ...change,
    };
    socket.send(JSON.stringify({ type: 'pushServiceCommand', command }));
    await expect
      .poll(() => frames.at(-1))
      .toMatchObject({
        type: 'serviceCommandAdmissionFailed',
        pushIndex: 1,
        failure: { code: 'service-command-capability-mismatch' },
      });
    expect(
      (await env.BUCKET.list({ prefix: 'actor-command-admission/' })).objects,
    ).toEqual([]);
    expect(
      await source.getRepoTableRows({ tableName: 'commands' }),
    ).toMatchObject({ result: { _tag: 'Success', success: { rows: [] } } });
  },
);

it('retains exact release selections across hibernation and rejects historical command versions', async () => {
  const secondChain = env.HISTORICAL_ACTOR_CONNECTION_CHAIN.getByName(
    Effect.runSync(
      serviceActorVersionChainNameUtils.makeName({
        ...key,
        serviceVersion: 2,
        actorVersion: 2,
      }),
    ),
  );
  const full = await openSocket('full');
  const empty = await openSocket('empty', {
    [admissionLock]: JSON.stringify(emptyLock),
    'x-zerospin-producer': 'null',
  });
  const secondHeaders = {
    ...headers,
    'x-zerospin-service-version': '2',
    [admissionLock]: JSON.stringify(secondLock),
  };
  const second = observe(
    await secondChain.fetch('https://actor/socket?_pk=second_release', {
      headers: {
        ...secondHeaders,
        'x-zerospin-producer': '"node_capability_two"',
      },
    }),
  );
  const peer = observe(
    await secondChain.fetch('https://actor/socket?_pk=second_peer', {
      headers: {
        ...secondHeaders,
        'x-zerospin-producer': '"node_capability_peer"',
      },
    }),
  );
  const secondViewer = {
    ...viewer,
    serviceVersion: 2,
    actorVersion: 2,
    nodeId: 'node_capability_two',
  };
  const peerViewer = { ...secondViewer, nodeId: 'node_capability_peer' };
  const emptyViewer = { ...viewer, nodeId: 'node_empty' };
  for (const [connection, identity] of [
    [full, viewer],
    [empty, emptyViewer],
    [second, secondViewer],
    [peer, peerViewer],
  ] as const) {
    await expect
      .poll(() => connection.frames.at(-1)?.type, { timeout: 6000 })
      .toBe('ready');
    connection.socket.send(
      JSON.stringify({ ...resume, nodeId: identity.nodeId }),
    );
    await expect
      .poll(() => connection.frames.at(-1)?.type)
      .toBe('replay-complete');
  }
  expect(await readLocks()).toEqual([
    { connectionId: 'empty', contractVersions: '{}', modelNames: '[]' },
    {
      connectionId: 'full',
      contractVersions: '{"probeCapability":1}',
      modelNames: '["reservation"]',
    },
  ]);
  expect(await secondChain.readConnectionLocks()).toEqual(
    ['second_peer', 'second_release'].map(connectionId => ({
      connectionId,
      contractVersions: '{"probeCapability":2}',
      modelNames: '["reservation"]',
    })),
  );
  await evictDurableObject(secondChain, { webSockets: 'hibernate' });
  expect(await secondChain.readConnectionPhases()).toEqual([
    { id: 'second_peer', phase: 'live' },
    { id: 'second_release', phase: 'live' },
  ]);
  const command = {
    kind: 'actor',
    commandName: 'probeCapability',
    sessionId: 'sesn_writer',
    sessionIndex: 1,
    pushIndex: 1,
    payload: '{}',
  };
  for (const [connection, identity, contractVersion] of [
    [empty, emptyViewer, 1],
    [second, secondViewer, 1],
    [peer, peerViewer, 99],
  ] as const) {
    connection.socket.send(
      JSON.stringify({
        type: 'pushServiceCommand',
        command: { ...command, ...identity, contractVersion },
      }),
    );
    await expect
      .poll(() => connection.frames.at(-1))
      .toMatchObject({
        type: 'serviceCommandAdmissionFailed',
        pushIndex: 1,
        failure: { code: 'service-command-capability-mismatch' },
      });
  }
  expect(
    (await env.BUCKET.list({ prefix: 'actor-command-admission/' })).objects,
  ).toEqual([]);
  expect(
    await source.getRepoTableRows({ tableName: 'commands' }),
  ).toMatchObject({ result: { _tag: 'Success', success: { rows: [] } } });
  for (const [connection, identity, contractVersion, serviceIndex] of [
    [full, viewer, 1, 1],
    [second, secondViewer, 2, 2],
    [peer, peerViewer, 2, 3],
  ] as const) {
    connection.socket.send(
      JSON.stringify({
        type: 'pushServiceCommand',
        command: { ...command, ...identity, contractVersion },
      }),
    );
    const admission = () =>
      connection.frames.find(frame => frame.type === 'serviceCommandAdmission');
    await expect.poll(admission).toEqual({
      type: 'serviceCommandAdmission',
      admission: {
        _tag: 'Admitted',
        id: expect.stringMatching(/^cmd_reservations_/),
      },
      pushIndex: 1,
    });
    const reply = admission();
    if (reply?.admission._tag !== 'Admitted') {
      expect.fail('Expected command admission');
    }
    const { result } = await source.getServiceCommand({ serviceIndex });
    expect(result).toMatchObject({
      _tag: 'Success',
      success: {
        id: reply.admission.id,
        serviceVersion: identity.serviceVersion,
        contractVersion,
      },
    });
  }
  for (const [connectionId, connection, contractVersions, modelNames] of [
    ['second_peer', peer, '{"probeCapability":99}', '["reservation"]'],
    ['second_release', second, '{"probeCapability":2}', '[]'],
  ] as const) {
    await secondChain.replaceConnectionLock({
      connectionId,
      contractVersions,
      modelNames,
    });
    connection.socket.send('{}');
    await expect.poll(() => connection.closeCode).toBe(4003);
    expect(connection.frames.at(-1)).toEqual({
      type: 'state-required',
      reason: 'connection-state-invalid',
    });
  }
  expect(await secondChain.readConnectionLocks()).toEqual([]);
});

it.each([
  ['duplicate models', { modelNames: '["reservation","reservation"]' }],
  ['unavailable model', { modelNames: '["reservation","other"]' }],
  ['unavailable contract', { contractVersions: '{"other":1}' }],
  ['malformed selection', { modelNames: '{}' }],
] as const)('blocks replay for %s in the retained lock', async (_, change) => {
  const state = await openSocket('retained');
  await expect.poll(() => state.frames.at(-1)?.type).toBe('ready');
  await runInDurableObject(chain, ({ db, schema }) => {
    const table = schema.connectionLocks;
    db.update(table)
      .set(change)
      .where(eq(table.connectionId, 'retained'))
      .run();
  });
  state.socket.send(JSON.stringify(resume));
  await expect.poll(() => state.closeCode).toBe(4003);
  expect(state.frames.slice(2)).toEqual([
    { type: 'state-required', reason: 'connection-state-invalid' },
  ]);
  expect(await readLocks()).toEqual([]);
});

it.each([
  ['serviceName', { serviceName: 'other' }],
  ['serviceVersion', { serviceVersion: 2 }],
  ['actorName', { actorName: 'other' }],
  ['actorVersion', { actorVersion: 2 }],
  ['nodeId', { nodeId: 'node_other' }],
  ['claims', { claims: { ...claims, claims: { role: 1 } } }],
] as const)(
  'rechecks retained %s before processing a live frame',
  async (_, change) => {
    const full = await openSocket('full');
    await expect.poll(() => full.frames.at(-1)?.type).toBe('ready');
    full.socket.send(JSON.stringify(resume));
    await expect.poll(() => full.frames.at(-1)?.type).toBe('replay-complete');
    await runInDurableObject(chain, instance => {
      const connection =
        instance.getConnection<IServiceConnectionState>('full');
      if (connection?.state?.phase !== 'live') {
        expect.fail('Expected live connection');
      }
      connection.setState({ ...connection.state, ...change });
    });
    full.socket.send('{}');
    await expect.poll(() => full.closeCode).toBe(4003);
    expect(full.frames.at(-1)).toEqual({
      type: 'state-required',
      reason: 'connection-state-invalid',
    });
    expect(await readLocks()).toEqual([]);
  },
);

function delivered({ frames }: IJoinedSocket) {
  return frames.flatMap(frame =>
    frame.type === 'commands' ? frame.commands : [],
  );
}

it('retains original Service submissions after compaction across sparse owner positions', async () => {
  const registration = {
    nodeId: viewer.nodeId,
    sessionName: viewer.sessionName,
    serviceVersion: release.serviceVersion,
    ...actorIdentity,
    claims,
    create: true,
  };
  expect((await source.registerNode(registration)).result._tag).toBe('Success');
  const work = {
    ...release,
    ...actorIdentity,
    claims,
    kind: 'actor',
    commandName: 'performReservationWork',
    contractVersion: 1,
  } as const;
  const success = { mode: 'noop', reservationId: 'rsv_selected', expiresAt: 7 };
  const failure = { ...success, mode: 'failure' };
  const commands = [success, failure].map((payload, index) => ({
    ...viewer,
    ...work,
    sessionId: 'sesn_writer' as const,
    sessionIndex: index + 1,
    pushIndex: index + 1,
    payload: JSON.stringify(payload),
  }));
  const admitted = await source.admitFromServiceNode({ commands });
  expect(admitted.result).toMatchObject({
    _tag: 'Success',
    success: [{ _tag: 'Admitted' }, { _tag: 'Admitted' }],
  });
  const bob = { ...claims, identity: { userId: 'rsv_bob' } };
  for (const [facts, payload] of [
    [claims, success],
    [bob, success],
    [claims, failure],
  ] as const) {
    const direct = await source.admitDirectCommand({
      command: {
        ...work,
        origin: 'direct',
        claims: facts,
        payload: JSON.stringify(payload),
      },
    });
    expect(direct.result._tag).toBe('Success');
  }
  expect((await source.executeCommandsThrough(5)).result._tag).toBe('Success');
  await expect
    .poll(() => source.getRepoTableRows({ tableName: 'finalizedPosition' }))
    .toMatchObject({
      result: {
        _tag: 'Success',
        success: { rows: [{ compactedThroughIndex: 5 }] },
      },
    });

  const history = Effect.runSync(
    getServiceActorChain({
      key: {
        systemId: key.systemId,
        serviceName: key.serviceName,
        actorName: key.actorName,
        identity: claims.identity,
      },
    }),
  );
  const expected = [];
  for (const [actorCommandIndex, serviceIndex, sessionIndex, payload, tag] of [
    [4, 5, null, failure, 'Failure'],
    [3, 3, null, success, 'Success'],
    [2, 2, 2, failure, 'Failure'],
    [1, 1, 1, success, 'Success'],
  ] as const) {
    const { result } = await source.getServiceCommand({ serviceIndex });
    if (result._tag === 'Failure' || !result.success?.outcome) {
      expect.fail('Missing original outcome');
    }
    const { id, outcome } = result.success;
    expect(outcome.result._tag).toBe(tag);
    expected.push({
      id,
      serviceIndex,
      actorCommandIndex,
      serviceVersion: 1,
      ...actorIdentity,
      commandName: work.commandName,
      contractVersion: 1,
      sessionId: sessionIndex === null ? null : 'sesn_writer',
      sessionIndex,
      payload,
      outcome: {
        phase: 'execution',
        ...outcome.result,
        finalizedAt: outcome.finalizedAt,
      },
    });
  }
  await expect
    .poll(async () => (await history.readPage({ limit: 10 })).result)
    .toEqual({
      _tag: 'Success',
      success: { hasOlder: false, commands: expected },
    });
});

it('filters real Actor selections and private failures while isolating broadcast teardown from committed history', async () => {
  const reader = await openSocket('reader');
  const editor = await openSocket('editor', {
    [admissionClaims]: JSON.stringify({
      ...claims,
      claims: { role: 'editor' },
    }),
  });
  const otherSession = await openSocket('other_session', {
    'x-zerospin-session-name': 'another',
    [admissionLock]: JSON.stringify({ ...lock, sessionName: 'another' }),
  });
  const otherNode = await openSocket('other_node', {
    'x-zerospin-producer': '"node_other"',
  });
  const peers = [otherSession, otherNode];
  const empty = await openSocket('empty', {
    [admissionLock]: JSON.stringify(emptyLock),
  });
  const invalid = await openSocket('invalid');
  for (const client of [reader, editor, ...peers, empty, invalid]) {
    const { socket, frames } = client;
    await expect.poll(() => frames.at(-1)?.type).toBe('ready');
    socket.send(
      JSON.stringify(
        client === otherNode ? { ...resume, nodeId: 'node_other' } : resume,
      ),
    );
    await expect.poll(() => frames.at(-1)?.type).toBe('replay-complete');
  }
  await runInDurableObject(chain, instance => {
    const connection =
      instance.getConnection<IServiceConnectionState>('invalid');
    if (connection === undefined || connection.state === null) {
      expect.fail('Expected a live connection');
    }
    connection.setState({
      ...connection.state,
      claims: { ...connection.state.claims, identity: { userId: 'two' } },
    });
  });
  const commands = [
    { commandName: 'createReservation', reservationId: 'rsv_selected' },
    { commandName: 'createReservation', reservationId: 'rsv_hidden' },
    {
      commandName: 'performReservationWork',
      reservationId: 'rsv_failed',
      mode: 'failure',
    },
  ].map(({ commandName, ...payload }, index) => ({
    ...viewer,
    kind: 'actor' as const,
    commandName,
    contractVersion: 1,
    sessionId: 'sesn_writer' as const,
    sessionIndex: index + 1,
    pushIndex: index + 1,
    payload: JSON.stringify({ ...payload, expiresAt: 60_000 }),
  }));
  expect(
    (await source.admitFromServiceNode({ commands })).result,
  ).toMatchObject({
    _tag: 'Success',
  });
  // The viewer cannot create the hidden reservation. A later system
  // command can, and its committed row must still stay out of this view.
  const admitted = await source.admitDirectCommand({
    command: {
      ...release,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_hidden',
        expiresAt: 60_000,
      }),
    },
  });
  expect(admitted.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(4)).result._tag).toBe('Success');
  expect(
    (await source.getServiceCommand({ serviceIndex: 4 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { actorName: 'system', outcome: { result: { _tag: 'Success' } } },
  });
  for (const client of [reader, editor, ...peers, empty]) {
    await expect
      .poll(() => delivered(client).map(command => command.serviceIndex))
      .toEqual([1, 2, 3, 4]);
  }
  const readerCommands = delivered(reader);
  const emptyCommands = delivered(empty);
  expect(
    readerCommands.map(command => command.delta.upserted.map(row => row.id)),
  ).toEqual([['rsv_selected'], [], [], []]);
  for (const peer of peers) {
    const commands = delivered(peer);
    expect(commands.map(command => command.delta)).toEqual(
      readerCommands.map(command => command.delta),
    );
    expect(
      commands.every(
        command => command.failure === null && command.pushIndex === undefined,
      ),
    ).toBe(true);
  }
  expect(emptyCommands.map(command => command.delta)).toEqual(
    Array(4).fill({ upserted: [], deleted: [] }),
  );
  for (const own of [readerCommands, delivered(editor), emptyCommands]) {
    expect(own.map(command => command.pushIndex)).toEqual([1, 2, 3, undefined]);
    expect(own[1]?.failure).toMatchObject({ code: 'operation-row-not-found' });
    expect(own[2]?.failure).toMatchObject({
      code: 'reservation-work-refused',
    });
  }
  expect(
    await runInDurableObject(repo, ({ db }) =>
      db.select().from(resources).all(),
    ),
  ).toHaveLength(2);
  const snapshot = await runInDurableObject(repo, instance =>
    instance.getSnapshot({
      serviceSessionLock: lock,
      claims,
      sessionName: 'viewer',
      nodeId: 'node_capability',
    }),
  );
  expect(snapshot.result).toMatchObject({
    _tag: 'Success',
    success: {
      serviceIndex: 4,
      resolvedThrough: 3,
      resources: [{ id: 'rsv_selected' }],
    },
  });
  await expect.poll(() => invalid.closeCode).toBe(4003);
  expect(delivered(invalid)).toEqual([]);
  await runInDurableObject(chain, instance => {
    const connection = instance.getConnection('reader');
    if (connection === undefined) expect.fail('Expected a live recipient');
    vi.spyOn(connection, 'send').mockImplementationOnce(() => {
      throw new Error('Socket send unavailable');
    });
    vi.spyOn(connection, 'close').mockImplementationOnce(() => {
      throw new Error('Socket close unavailable');
    });
  });
  expect(
    (
      await chain.appendExposedCommands({
        sourceKey: key,
        commands: [
          {
            serviceIndex: 5,
            dispositionChainHash: '5'.repeat(64),
            id: 'cmd_broadcast_cleanup',
            commandName: 'probeCapability',
            delta: { upserted: [], deleted: [] },
            commandResolution: null,
          },
        ],
      })
    ).result._tag,
  ).toBe('Success');
  await expect
    .poll(() => editor.frames.at(-1))
    .toMatchObject({ type: 'commands', commands: [{ serviceIndex: 5 }] });
  await runInDurableObject(chain, instance =>
    Effect.runPromise(instance.archiveFanout.drain()),
  );
  const browserHistory: Pick<ServiceActorVersionChain, 'getBrowserCommands'> =
    chain;
  const history = await browserHistory.getBrowserCommands({
    afterServiceIndex: 0,
    models: lock.models,
  });
  expect(history.result).toMatchObject({
    _tag: 'Success',
    success: {
      serviceIndex: 5,
      commands: [1, 2, 3, 4, 5].map(serviceIndex => ({ serviceIndex })),
    },
  });
  const privateProgress = await chain.getResolvedThrough({
    owner: {
      ...key,
      ...viewer,
      claims: { ...claims, claims: { role: 'editor' } },
    },
    afterOutcomeIndex: 0,
    throughServiceIndex: 5,
  });
  expect(privateProgress.result).toMatchObject({ _tag: 'Success', success: 3 });
  expect((await readLocks()).map(row => row.connectionId)).toEqual([
    'editor',
    'empty',
    'other_node',
    'other_session',
  ]);
  expect(
    await runInDurableObject(chain, ({ db, schema }) => ({
      public: db.select().from(schema.exposedCommands).all(),
      private: db.select().from(schema.commandResolutions).all(),
    })),
  ).toEqual({ public: [], private: [] });
});

it('withholds archived replay when retained connection authority disappears during an Archive read', async () => {
  expect(
    (
      await chain.appendExposedCommands({
        sourceKey: key,
        commands: [
          {
            serviceIndex: 1,
            dispositionChainHash: '1'.repeat(64),
            id: 'cmd_disposed_archive_replay',
            commandName: 'probeCapability',
            delta: { upserted: [], deleted: [] },
            commandResolution: {
              nodeId: 'node_capability',
              pushIndex: 1,
              sessionName: 'viewer',
              claims: { identity: claims.identity },
              failure: null,
            },
          },
        ],
      })
    ).result._tag,
  ).toBe('Success');
  await runInDurableObject(chain, instance =>
    Effect.runPromise(instance.archiveFanout.drain()),
  );
  const { socket, frames } = await openSocket('archive_disposal');
  await expect.poll(() => frames.at(-1)?.type).toBe('ready');
  const releaseRead = Promise.withResolvers<void>();
  const summary = ServiceActorVersionArchive.prototype.getResolutionSummary;
  const read = vi
    .spyOn(ServiceActorVersionArchive.prototype, 'getResolutionSummary')
    .mockImplementationOnce(
      async function (this: ServiceActorVersionArchive, props) {
        await releaseRead.promise;
        return summary.call(this, props);
      },
    );
  const synchronization = vi.spyOn(
    ServiceActorVersionChain.prototype,
    'onMessage',
  );
  let sent = 0;
  await runInDurableObject(chain, instance => {
    const connection = instance.getConnection('archive_disposal')!;
    const send = connection.send.bind(connection);
    vi.spyOn(connection, 'send').mockImplementation(message => {
      sent++;
      send(message);
    });
  });
  socket.send(JSON.stringify(resume));
  try {
    await expect.poll(() => read.mock.calls.length).toBe(1);
    await runInDurableObject(chain, instance => {
      const connection = instance.getConnection('archive_disposal')!;
      instance.db
        .delete(instance.schema.connectionLocks)
        .where(eq(instance.schema.connectionLocks.connectionId, connection.id))
        .run();
      expect(
        instance.db.select().from(instance.schema.connectionLocks).all(),
      ).toEqual([]);
      expect(connection.state).not.toBeNull();
      expect(connection.readyState).toBe(1);
    });
  } finally {
    releaseRead.resolve();
  }
  expect(synchronization).toHaveBeenCalledOnce();
  await synchronization.mock.results[0]!.value;
  expect(sent).toBe(0);
});

it('preserves hibernating attachments, prunes absent admissions atomically, and disposes actual error and close paths', async () => {
  const awaiting = await openSocket('awaiting', {
    'x-zerospin-producer': '"node_awaiting"',
  });
  const live = await openSocket('live', {
    'x-zerospin-producer': '"node_live"',
  });
  const replaying = await openSocket('replaying', {
    'x-zerospin-producer': '"node_replaying"',
  });
  for (const { frames } of [awaiting, live, replaying]) {
    await expect.poll(() => frames.at(-1)?.type).toBe('ready');
  }
  live.socket.send(JSON.stringify({ ...resume, nodeId: 'node_live' }));
  await expect.poll(() => live.frames.at(-1)?.type).toBe('replay-complete');
  await runInDurableObject(chain, async instance => {
    const { db, schema } = instance;
    const replaying =
      instance.getConnection<IServiceConnectionState>('replaying');
    if (replaying === undefined || replaying.state === null) {
      expect.fail('Expected a retained connection');
    }
    replaying.setState({
      ...replaying.state,
      phase: 'replaying',
      nodeId: 'node_replaying',
    });
    db.insert(schema.connectionLocks)
      .values(
        ['orphan_one', 'orphan_two'].map(connectionId => ({
          connectionId,
          contractVersions: '{}',
          modelNames: '[]',
        })),
      )
      .run();
    const retained = db.select().from(schema.connectionLocks).all();
    const reconcile = reconcileConnectionLocks(
      db,
      instance.getConnections.bind(instance),
    ).pipe(Effect.exit);
    {
      const iterator = instance.getConnections();
      const prototype = Object.getPrototypeOf(iterator);
      const next = prototype.next;
      let enumerated = 0;
      using _enumeration = vi
        .spyOn(prototype, 'next')
        .mockImplementation(function (this: Iterator<unknown>) {
          if (++enumerated === 2) {
            throw new Error('Socket enumeration interrupted');
          }
          return next.call(this);
        });
      expect(
        Exit.isFailure(await config.managedRuntime.runPromise(reconcile)),
      ).toBe(true);
      expect(db.select().from(schema.connectionLocks).all()).toEqual(retained);
    }
    db.run(
      sql`CREATE TRIGGER reject_pruning BEFORE DELETE ON connectionLocks WHEN OLD.connectionId = 'orphan_two' BEGIN SELECT RAISE(ABORT, 'connection-pruning-unavailable'); END`,
    );
    expect(
      Exit.isFailure(await config.managedRuntime.runPromise(reconcile)),
    ).toBe(true);
    expect(db.select().from(schema.connectionLocks).all()).toEqual(retained);
    db.run(sql`DROP TRIGGER reject_pruning`);
  });
  await evictDurableObject(chain, { webSockets: 'hibernate' });
  await chain.awaitStartup();
  expect((await readLocks()).map(row => row.connectionId)).toEqual([
    'awaiting',
    'live',
    'replaying',
  ]);
  expect(
    await runInDurableObject(chain, instance =>
      Array.from(
        instance.getConnections<IServiceConnectionState>(),
        connection => [
          connection.id,
          connection.state?.phase,
          connection.readyState,
        ],
      ).sort(([left], [right]) => String(left).localeCompare(String(right))),
    ),
  ).toEqual([
    ['awaiting', 'awaiting-resume', 1],
    ['live', 'live', 1],
    ['replaying', 'replaying', 1],
  ]);
  awaiting.socket.send(JSON.stringify({ ...resume, nodeId: 'node_awaiting' }));
  await expect.poll(() => awaiting.frames.at(-1)?.type).toBe('replay-complete');
  await runInDurableObject(chain, async instance => {
    const connection = instance.getConnection<IServiceConnectionState>('live');
    if (connection === undefined) expect.fail('Expected a live connection');
    await instance.onError(connection, new Error('Socket transport failed'));
  });
  await expect.poll(() => live.closeCode).toBe(1011);
  replaying.socket.send('not json');
  await expect.poll(() => replaying.closeCode).toBe(4003);
  awaiting.socket.close();
  await expect.poll(readLocks).toEqual([]);
  expect(
    await runInDurableObject(chain, ({ db, schema }) =>
      db.select().from(schema.exposedCommands).all(),
    ),
  ).toEqual([]);
});

describe('on an admitted socket', () => {
  beforeEach(async () => {
    const { frames } = await openSocket('admitted');
    await expect.poll(() => frames.at(-1)?.type).toBe('ready');
  });
  function admittedConnection(instance: ServiceActorVersionChain) {
    const connection =
      instance.getConnection<IServiceConnectionState>('admitted');
    if (connection?.state?.phase !== 'awaiting-resume') {
      throw new Error('Expected an admitted connection');
    }
    return {
      db: instance.db,
      table: instance.schema.connectionLocks,
      connection,
      admission: connection.state,
    };
  }

  it('compensates interruption during lock encoding', async () => {
    await runInDurableObject(chain, async instance => {
      const { db, table, connection, admission } = admittedConnection(instance);
      db.delete(table).where(eq(table.connectionId, connection.id)).run();
      const interrupted = await config.managedRuntime.runPromise(
        Effect.withFiber(current =>
          installConnection({
            db,
            connection,
            admission,
            lock: {
              ...lock,
              get contracts() {
                current.interruptUnsafe();
                return lock.contracts;
              },
            },
          }),
        ).pipe(Effect.forkChild, Effect.flatMap(Fiber.await)),
      );
      expect(Exit.hasInterrupts(interrupted)).toBe(true);
      expect(connection.state).toBeNull();
      expect(db.select().from(table).all()).toEqual([]);
    });
  });

  it('compensates failed attachment after inserting the lock', async () => {
    await runInDurableObject(chain, async instance => {
      const { db, table, connection, admission } = admittedConnection(instance);
      db.delete(table).where(eq(table.connectionId, connection.id)).run();
      let inserted = false;
      using attachment = vi
        .spyOn(connection, 'setState')
        .mockImplementationOnce(() => {
          inserted = db.select().from(table).all().length === 1;
          throw new Error('Connection attachment unavailable');
        });
      const exit = await config.managedRuntime.runPromise(
        installConnection({ db, connection, lock, admission }).pipe(
          Effect.exit,
        ),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(attachment).toHaveBeenCalled();
      expect(inserted).toBe(true);
      expect(connection.state).toBeNull();
      expect(db.select().from(table).all()).toEqual([]);
    });
  });

  it('attempts every teardown action even when fencing, sending and closing fail', async () => {
    await runInDurableObject(chain, instance => {
      const { db, table, connection } = admittedConnection(instance);
      {
        using fence = vi
          .spyOn(connection, 'setState')
          .mockImplementationOnce(() => {
            throw new Error('Fence unavailable');
          });
        using send = vi.spyOn(connection, 'send').mockImplementationOnce(() => {
          throw new Error('Send unavailable');
        });
        using close = vi
          .spyOn(connection, 'close')
          .mockImplementationOnce(() => {
            throw new Error('Close unavailable');
          });
        expect(() =>
          disposeConnection({
            db,
            connection,
            code: 4003,
            message: { type: 'state-required', reason: 'server-failure' },
          }),
        ).toThrow('Close unavailable');
        expect(fence).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledOnce();
        expect(db.select().from(table).all()).toEqual([]);
      }
      disposeConnection({ db, connection, code: 4003 });
      disposeConnection({ db, connection, code: 4003 });
      expect(connection.state).toBeNull();
      expect(db.select().from(table).all()).toEqual([]);
    });
  });

  it('fences the socket before failed deletion and reclaims the lock on retry', async () => {
    await runInDurableObject(chain, instance => {
      const { db, table, connection } = admittedConnection(instance);
      db.run(
        sql`CREATE TRIGGER reject_disposal BEFORE DELETE ON connectionLocks BEGIN SELECT RAISE(ABORT, 'connection-disposal-unavailable'); END`,
      );
      try {
        expect(() =>
          disposeConnection({ db, connection, code: 4003 }),
        ).toThrow();
        expect(connection.state).toBeNull();
        expect(db.select().from(table).all()).toHaveLength(1);
      } finally {
        db.run(sql`DROP TRIGGER reject_disposal`);
      }
      // A second disposal must reclaim the lock without sending on the closing socket.
      using send = vi.spyOn(connection, 'send');
      using close = vi.spyOn(connection, 'close');
      disposeConnection({
        db,
        connection,
        code: 4003,
        message: { type: 'state-required', reason: 'server-failure' },
      });
      expect(send).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(db.select().from(table).all()).toEqual([]);
    });
  });
});

const employeeActor = system.services.reservations.releases[1].actors.employee;
const employeeSelection = {
  actorName: employeeActor.name,
  actorVersion: employeeActor.version,
};
const employeeLock = makeServiceSessionLock({
  ...release,
  ...employeeSelection,
  kind: 'service',
  sessionName: 'employees',
  identity: employeeActor.authentication.identity,
  claimsSchema: employeeActor.claimsSchema,
  models: employeeActor.session.exposedModels,
  modelNames: ['reservation'],
  contracts: employeeActor.contracts,
});

it('rejects nonportable asserted facts before sending a direct command', async () => {
  const http = routeServiceHttp();
  const reservations = makeSystemApi({
    url,
    secretKey: 'sk_dev',
  }).getServiceApi(reservationsV1);
  const employee = reservations.actors.employee({
    identity: { employee: 'alice', organization: 'rsv_red' },
    claims: { role: 'private-role', quota: Infinity },
  });
  const error = await Effect.runPromise(
    Effect.flip(employee.rejectProbeObservation({ reservationId: 'rsv_red' })),
  );
  expect(error).toMatchObject({ code: 'actor-facts-invalid' });
  expect(http).not.toHaveBeenCalled();
});

it('rejects nonportable authenticated facts before a ticket or Service position is allocated', async () => {
  const access = await serviceApi().admit({
    ...employeeSelection,
    credentials: 'unbounded',
  });
  const session = await access.authorize({
    sessionName: 'employees',
    serviceSessionLock: employeeLock,
  });
  const ticket = await session.createWebSocketTicket({
    args: [{ serviceVersion: 1 }],
    traceContext: null,
  });
  expect(ticket.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'identity-result-invalid' },
  });
  expect(await readTickets()).toEqual([]);

  routeServiceHttp();
  const reservations = makeActorApi({ url }).getServiceApi(reservationsV1);
  const unbounded = reservations.actors.employee({ credentials: 'unbounded' });
  const error = await Effect.runPromise(
    Effect.flip(unbounded.rejectProbeObservation({ reservationId: 'rsv_red' })),
  );
  expect(error).toMatchObject({ code: 'identity-result-invalid' });
  expect((await source.getServiceCommand({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  const alice = reservations.actors.employee({ credentials: 'alice' });
  const outcome = await Effect.runPromise(
    alice.rejectProbeObservation({ reservationId: 'rsv_red' }),
  );
  expect(outcome.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'fixture-continuation-failed' },
  });
  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      claims: { identity: { employee: 'alice' }, claims: { quota: 1 } },
    },
  });
});

it('keeps separate Service projections for employees in the same organization', async () => {
  const api = serviceApi();
  const openEmployeeSocket = async (ticket: string) =>
    observe(
      await systemRepo.fetch(
        new Request(
          `https://system/ws-service-session-commands?ticket=${ticket}`,
          { headers: { Upgrade: 'websocket' } },
        ),
      ),
    );
  const fetch = vi.spyOn(ServiceActorVersionChain.prototype, 'fetch');
  const readers = [];
  for (const employee of ['alice', 'bob', 'carol']) {
    const access = await api.admit({
      ...employeeSelection,
      credentials: employee,
    });
    const session = await access.authorize({
      sessionName: 'employees',
      serviceSessionLock: employeeLock,
    });
    const { result } = await session.createWebSocketTicket({
      args: [{ serviceVersion: 1 }],
      traceContext: null,
    });
    if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
    const organization = employee === 'carol' ? 'rsv_blue' : 'rsv_red';
    expect(result.success.claims).toEqual({
      identity: { employee, organization },
      identityBindings: {},
    });
    const socket = await openEmployeeSocket(result.success.ticket);
    const address = {
      ...release,
      ...employeeSelection,
      systemId: key.systemId,
      projection: { organization },
    };
    expect(fetch.mock.contexts.at(-1)).toMatchObject({ key: address });
    const view = env.SERVICE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(
        serviceActorVersionRepoNameUtils.makeName({
          ...address,
          identity: result.success.claims.identity,
        }),
      ),
    );
    await runDurableObjectAlarm(view);
    await expect.poll(() => socket.frames.at(-1)?.type).toBe('ready');
    socket.socket.send(
      JSON.stringify({ ...resume, nodeId: 'node_' + employee }),
    );
    await expect.poll(() => socket.frames.at(-1)?.type).toBe('replay-complete');
    readers.push({
      employee,
      session,
      socket,
      claims: result.success.claims,
      address,
    });
  }
  expect(new Set(fetch.mock.contexts).size).toBe(3);
  const [alice, bob] = readers;
  if (!alice || !bob) expect.fail('Missing employees');
  alice.socket.socket.send(
    JSON.stringify({
      type: 'pushServiceCommand',
      command: {
        ...release,
        ...employeeSelection,
        claims: alice.claims,
        kind: 'actor',
        sessionName: 'employees',
        nodeId: 'node_alice',
        sessionId: 'sesn_alice',
        sessionIndex: 1,
        pushIndex: 1,
        commandName: 'rejectProbeObservation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId: 'rsv_red' }),
      },
    }),
  );
  for (const { employee, session, socket } of readers) {
    await expect.poll(() => delivered(socket).length).toBe(1);
    const own = employee === 'alice';
    await expect
      .poll(
        async () =>
          (
            await session.getCommandHistory({
              args: [{ limit: 50 }],
              traceContext: null,
            })
          ).result,
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          hasOlder: false,
          commands: own
            ? [
                {
                  actorCommandIndex: 1,
                  serviceIndex: 1,
                  sessionId: 'sesn_alice',
                  sessionIndex: 1,
                  outcome: {
                    _tag: 'Failure',
                    phase: 'execution',
                    failure: { code: 'fixture-continuation-failed' },
                  },
                },
              ]
            : [],
        },
      });
    const [first] = delivered(socket);
    expect(first?.pushIndex).toBe(own ? 1 : undefined);
    expect(first?.failure?.code ?? null).toBe(
      own ? 'fixture-continuation-failed' : null,
    );
    const snapshot = await session.getSnapshot({
      args: [{ nodeId: 'node_' + employee }],
      traceContext: null,
    });
    expect(snapshot.result).toMatchObject({
      _tag: 'Success',
      success: { resolvedThrough: own ? 1 : 0, resources: [] },
    });
    const { result } = await session.createWebSocketTicket({
      args: [{ serviceVersion: 1 }],
      traceContext: null,
    });
    if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
    const replay = await openEmployeeSocket(result.success.ticket);
    await expect.poll(() => replay.frames.at(-1)?.type).toBe('ready');
    replay.socket.send(
      JSON.stringify({ ...resume, nodeId: 'node_' + employee }),
    );
    await expect
      .poll(() => replay.frames.at(-1))
      .toMatchObject({ type: 'replay-complete', outcomeIndex: own ? 1 : 0 });
    expect(delivered(replay)).toEqual(delivered(socket));
    replay.socket.close();
  }
  // Delivery filters cannot prove that another organization's history is free of Alice's result.
  for (const { employee, address } of readers) {
    if (employee === 'bob') continue;
    const history = env.SERVICE_ACTOR_VERSION_CHAIN.getByName(
      Effect.runSync(serviceActorVersionChainNameUtils.makeName(address)),
    );
    await runInDurableObject(history, instance =>
      Effect.runPromise(instance.archiveFanout.drain()),
    );
    const archive: Pick<ServiceActorVersionArchive, 'getExposedCommand'> =
      env.SERVICE_ACTOR_VERSION_ARCHIVE.getByName(
        Effect.runSync(
          serviceActorVersionArchiveNameUtils.makeName({
            ...address,
            firstServiceIndex: 1,
          }),
        ),
      );
    const retained = await archive.getExposedCommand({ serviceIndex: 1 });
    expect(retained.result).toMatchObject({
      _tag: 'Success',
      success: {
        serviceIndex: 1,
        commandResolution:
          employee === 'alice'
            ? {
                nodeId: 'node_alice',
                pushIndex: 1,
                claims: { identity: alice.claims.identity },
              }
            : null,
      },
    });
  }
  const borrowed = await bob.session.getSnapshot({
    args: [{ nodeId: 'node_alice' }],
    traceContext: null,
  });
  expect(borrowed.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-recovery-caller-mismatch' },
  });

  const created = await source.executeDirectCommand({
    command: {
      ...release,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_red', expiresAt: 12345 }),
    },
  });
  expect(created.result).toMatchObject({
    _tag: 'Success',
    success: { result: { _tag: 'Success' } },
  });
  for (const { employee, session, socket } of readers) {
    if (employee !== 'bob') {
      await expect.poll(() => delivered(socket).length).toBe(2);
    }
    const { result } = await session.getSnapshot(snapshotRequest);
    const history = await session.getBrowserCommands({
      args: [{ serviceVersion: 1, afterServiceIndex: 1 }],
      traceContext: null,
    });
    if (employee === 'bob') {
      const denied = {
        _tag: 'Failure',
        failure: { code: 'session-access-revoked' },
      };
      expect(result).toMatchObject(denied);
      expect(history.result).toMatchObject(denied);
      expect(
        (
          await session.getCommandHistory({
            args: [{ limit: 50 }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject(denied);
      await expect.poll(() => socket.closeCode).toBe(4003);
      expect(socket.closeReason).toBe('session-access-revoked');
      expect(delivered(socket)).toHaveLength(1);
      continue;
    }
    const rows = employee === 'alice' ? [{ id: 'rsv_red' }] : [];
    expect(result).toMatchObject({
      _tag: 'Success',
      success: { resources: rows, resolvedThrough: 0 },
    });
    const commands = [
      { delta: { upserted: rows, deleted: [] }, failure: null },
    ];
    expect(delivered(socket).slice(1)).toMatchObject(commands);
    expect(history.result).toMatchObject({
      _tag: 'Success',
      success: { commands },
    });
    expect(
      JSON.stringify([result, history.result, delivered(socket).slice(1)]),
    ).not.toMatch(
      /expiresAt|private-role|permission|reservationNote|pushIndex/,
    );
  }
});
