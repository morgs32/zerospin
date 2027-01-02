import { it } from '@effect/vitest';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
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
import { primitives } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import type { GatewayApi } from '../../src/GatewayApi/GatewayApi.ts';
import { getLocalServiceVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import type { IServiceActorSessionAdmission } from '../../src/ownerOperations/validateNativeActorSession.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { validateServiceSessionLock } from '../../src/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.ts';
import { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import { getServiceChain } from '../../src/ServiceChain/getServiceChain.ts';
import { genesisDispositionChainHash } from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { applyEvaluatedCommands } from '../../src/serviceProjection/applyEvaluatedCommands.ts';
import * as workerConfiguration from '../../src/workerConfiguration/workerConfiguration.ts';
import { activateReleaseRetirements } from '../activateReleaseRetirements.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationNoteV1 } from '../service-queries/reservationNoteV1.ts';

import type { ActorConnectionTestSystemRepo } from './actorConnectionTestWorkers.ts';
import { reservationsV1 } from './reservationsV1.ts';
import { reservationsV2 } from './reservationsV2.ts';
import config, { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      CONNECTIONS_SYSTEM: Fetcher;
      ACTOR_CONNECTION_TEST_SYSTEM_REPO: DurableObjectNamespace<ActorConnectionTestSystemRepo>;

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
    contracts: {
      renewSelectedReservation: actor.contracts.renewSelectedReservation,
    },
    models: { reservation: reservationV1 },
    modelNames: ['reservation'],
  });
});
const lock = locks[0]!;
const recoveryActor =
  system.services.reservations.releases[1].actors.capabilityViewer;
const recoveryLock = makeServiceSessionLock({
  ...release,
  ...actorIdentity,
  kind: 'service',
  identity: recoveryActor.authentication.identity,
  sessionName: 'viewer',
  claimsSchema: recoveryActor.claimsSchema,
  contracts: recoveryActor.contracts,
  models: recoveryActor.exposedModels,
  modelNames: ['reservation'],
});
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
};
const snapshotRequest: { args: [{ nodeId: null }]; traceContext: null } = {
  args: [{ nodeId: null }],
  traceContext: null,
};
const spec = makeSystemSpec({ system });
const admission = {
  kind: 'serviceActor' as const,
  projection: key.projection,
  nodeId: null,
  ...release,
  claims,
  serviceSessionLock: lock,
};
const sourceKey = {
  systemId: key.systemId,
  ...release,
  ...actorIdentity,
  identity: claims.identity,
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

async function issueUpgrade(
  overrides: Partial<IServiceActorSessionAdmission> = {},
) {
  const { result } = await systemRepo.createSessionWebSocketTicket({
    admission: { ...admission, nodeId: viewer.nodeId, ...overrides },
  });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
  return new Request(
    `https://system/ws-service-session-commands?ticket=${result.success}`,
    { headers: { Upgrade: 'websocket' } },
  );
}
async function openSocket(overrides?: Parameters<typeof issueUpgrade>[0]) {
  return observe(await systemRepo.fetch(await issueUpgrade(overrides)));
}

async function readTickets() {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await systemRepo.getRepoTableRows({ tableName: 'sessionWebSocketTickets' });
  if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
  return result.success.rows;
}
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

beforeEach(async () => {
  await reset();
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
  expect(service.createReservation).toBeUndefined();
  // @ts-expect-error Only the trusted API grants privileged reads.
  expect(service.queries).toBeUndefined();
  const forged = { credentials: { token: 'reader' as const }, ...claims };
  // @ts-expect-error Verified facts cannot be asserted even through a prebuilt value.
  const actor = service.actors.capabilityViewer(forged);
  expect(
    await Effect.runPromise(Effect.flip(actor.renewSelectedReservation({}))),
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
  expect(outcome._tag).toBe('Success');
  const { result } = await source.getServiceCommand({ serviceIndex: 1 });
  if (result._tag === 'Failure' || !result.success) {
    expect.fail('Missing Service command');
  }
  expect(result.success).toMatchObject({
    serviceName: 'reservations',
    serviceVersion: 2,
    actorName: 'capabilityViewer',
    actorVersion: 2,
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
    await Effect.runPromise(Effect.flip(actor.renewSelectedReservation({}))),
  ).toMatchObject({
    code: 'session-access-revoked',
  });
  expect(http).toHaveBeenCalledTimes(2);
  expect((await source.getServiceCommand({ serviceIndex: 2 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
});

it('refuses trusted direct admission for a declared Session initializer', async () => {
  const direct = await source.admitDirectCommand({
    command: {
      serviceName: 'reservations',
      serviceVersion: 2,
      origin: 'direct',
      commandName: 'performReservationWork',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_selected',
        expiresAt: 60000,
        mode: 'success',
      }),
    },
  });
  expect(direct.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });
  expect((await source.getServiceCommand({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
});

it('opens with a declared initializer that has no trusted direct grant', async () => {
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
  const hold = 'session-initializer/hold-execution';
  const descendant = 'session-initializer/hold-descendant';
  await env.BUCKET.put(hold, 'hold');
  await env.BUCKET.put(descendant, 'hold');
  let opened = false;
  const pending = session
    .createWebSocketTicket({
      args: [{ serviceVersion: 2 }],
      traceContext: null,
    })
    .then(ticket => {
      opened = true;
      return ticket;
    });
  // A pre-commit assertion can fail before the test reaches its await of the ticket.
  void pending.catch(() => {});
  try {
    await expect
      .poll(
        async () =>
          (await env.BUCKET.head('session-initializer/execution-entered')) !==
          null,
      )
      .toBe(true);
    expect(
      (await source.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: null },
    });
    expect(opened).toBe(false);
    expect(await readTickets()).toEqual([]);
    await env.BUCKET.put(hold, 'release');
    const ticket = await pending;
    if (ticket.result._tag === 'Failure') {
      expect.fail(
        ticket.result.failure.code + ' ' + ticket.result.failure.message,
      );
    }
    const { openProof, claims: expectedClaims } = ticket.result.success;
    if (!openProof) expect.fail('Expected the proof of the initialized open');
    expect(openProof.initializedThrough).toBe(1);
    const socket = observe(
      await systemRepo.fetch(
        new Request(
          `https://system/ws-service-session-commands?ticket=${ticket.result.success.ticket}`,
          { headers: { Upgrade: 'websocket' } },
        ),
      ),
    );
    await expect
      .poll(() => socket.frames.at(-1)?.type, { timeout: 5000 })
      .toBe('ready');
    using baseline = newSyncRpcSession<GatewayApi>(url);
    const snapshot = await baseline
      .service({
        publishableKey: 'pk_dev',
        systemName: system.name,
        name: 'reservations',
        version: 2,
      })
      .admit({
        actorName: 'capabilityViewer',
        actorVersion: 2,
        credentials: { token: 'reader' },
      })
      .authorize({
        sessionName: secondLock.sessionName,
        serviceSessionLock: secondLock,
        expectedClaims,
        openProof,
      })
      .getSnapshot(snapshotRequest);
    await expect
      .poll(
        async () =>
          (await env.BUCKET.head('session-initializer/descendant-entered')) !==
          null,
      )
      .toBe(true);
    if (snapshot.result._tag === 'Failure') {
      expect.fail(JSON.stringify(snapshot.result.failure));
    }
    expect(snapshot.result).toMatchObject({
      _tag: 'Success',
      success: {
        serviceIndex: 1,
        resources: expect.arrayContaining([
          expect.objectContaining({ id: 'rsv_selected', expiresAt: 60001 }),
        ]),
      },
    });
    expect(
      (await source.getServiceCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({ _tag: 'Success', success: null });
    expect(
      (await source.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        serviceName: 'reservations',
        serviceVersion: 2,
        origin: 'initialization',
        actorName: 'capabilityViewer',
        actorVersion: 2,
        commandName: 'performReservationWork',
        contractVersion: 1,
        outcome: { _tag: 'Success' },
      },
    });
  } finally {
    await env.BUCKET.put(hold, 'release');
    await env.BUCKET.put(descendant, 'release');
  }
});

it('refuses an ungranted command without running the provisioning initializer', async () => {
  routeServiceHttp();
  using gateway = newSyncRpcSession<IActorGatewayRpc>(url);
  const reply = await gateway.executeServiceActorCommand({
    args: [
      {
        ...release,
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
  ['reserved System name', { actorName: 'system' }],
  ['privileged query', { query: 'countReservations' }],
  ['forged origin', { origin: 'direct' }],
  ['asserted facts beside the arguments', {}, { claims }],
] as const)(
  'refuses %s on the credential-only Service RPC before admission',
  async (...[_, forged, envelope]) => {
    routeServiceHttp();
    using gateway = newSyncRpcSession<IActorGatewayRpc>(url);
    const command = {
      ...release,
      ...actorIdentity,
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

it('pins a Service resource page during delivery and refuses another read after retirement', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const durableObjectId =
    env.SERVICE_ACTOR_VERSION_REPO.idFromName(repoName).toString();
  const client = await openSocket();
  await expect
    .poll(() => client.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  client.socket.send(JSON.stringify(resume));
  await expect
    .poll(() => client.frames.at(-1)?.type, { timeout: 5_000 })
    .toBe('recovery-required');

  const authorization = Promise.withResolvers<void>();
  const check = ServiceVersionRepo.prototype.checkSessionAccess;
  const paused = vi
    .spyOn(ServiceVersionRepo.prototype, 'checkSessionAccess')
    .mockImplementationOnce(async function (this: ServiceVersionRepo, request) {
      const decision = await check.call(this, request);
      await authorization.promise;
      return decision;
    });
  const page = readResources(client);
  try {
    await expect.poll(() => paused.mock.calls.length).toBe(1);
    expect((await catalog.reconcileReleaseUse(release)).result).toMatchObject({
      _tag: 'Success',
      success: [
        {
          status: 'active',
          release,
          repoName,
          durableObjectId,
          repoType: 'ServiceActorVersionRepo',
          reads: [{ method: 'serviceSocket', count: 1 }],
        },
      ],
    });
  } finally {
    authorization.resolve();
  }
  expect(await page).toMatchObject({ checkpoint: genesis, rows: [] });
  expect((await activateReleaseRetirements([release]))._tag).toBe('Success');
  await expect
    .poll(async () => (await catalog.retireReleases([release])).result, {
      timeout: 5_000,
    })
    .toMatchObject({
      _tag: 'Success',
      success: { status: 'retired', releases: [release] },
    });
  client.socket.send(
    JSON.stringify({
      type: 'readResourceChanges',
      request: { afterIndex: null },
    }),
  );
  await expect.poll(() => client.closeReason).toBe('session-access-revoked');
  expect(
    client.frames.filter(frame => frame.type === 'resourcePage'),
  ).toHaveLength(1);
}, 15_000);

it('resumes a hibernated Service socket at its durable checkpoint', async () => {
  const client = await openSocket();
  await expect
    .poll(() => client.frames, { timeout: 6000 })
    .toEqual([{ type: 'initializing' }, { type: 'ready' }]);
  await evictDurableObject(repo, { webSockets: 'hibernate' });
  client.socket.send(JSON.stringify(resume));
  await expect
    .poll(() => client.frames.at(-1))
    .toEqual({
      type: 'recovery-required',
      ...genesis,
    });
});

it.each([1, 2] as const)(
  'keeps the Service release %d feed after all authorized sockets close',
  async serviceVersion => {
    const address = { ...release, serviceVersion };
    const actor =
      system.services.reservations.releases[serviceVersion].actors
        .membershipViewer;
    const memberClaims = { identity: { id: 'rsv_member' } };
    const memberLock = makeServiceSessionLock({
      identity: actor.authentication.identity,
      kind: 'service',
      ...address,
      actorName: actor.name,
      actorVersion: actor.version,
      sessionName: 'viewer',
      claimsSchema: actor.claimsSchema,
      contracts: {},
      models: { reservation: reservationV1 },
      modelNames: ['reservation'],
    });
    const options = {
      serviceVersion,
      projection: {},
      claims: memberClaims,
      serviceSessionLock: memberLock,
    };
    const first = await openSocket({
      ...options,
      serviceSessionLock: { ...memberLock, models: {} },
    });
    const second = await openSocket(options);
    for (const peer of [first, second]) {
      await expect
        .poll(() => peer.frames.at(-1)?.type, { timeout: 5000 })
        .toBe('ready');
      peer.socket.send(JSON.stringify(resume));
      await expect
        .poll(() => peer.frames.at(-1)?.type)
        .toBe('recovery-required');
    }

    const locks = [];
    for (const peer of [first, second]) {
      peer.socket.send(
        JSON.stringify({
          type: 'readResourceChanges',
          request: { afterIndex: null },
        }),
      );
      await expect.poll(() => peer.frames.at(-1)?.type).toBe('resourcePage');
      const response = peer.frames.at(-1);
      if (response?.type !== 'resourcePage' || !response.page.checkpoint) {
        expect.fail(
          'Expected the completed view for the attached Session lock',
        );
      }
      expect(response.page.checkpoint).toEqual(genesis);
      locks.push(response.page.view);
    }
    expect(locks[0]).not.toBe(locks[1]);

    const memberRepo = env.SERVICE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(
        serviceActorVersionRepoNameUtils.makeName({
          systemId: key.systemId,
          ...address,
          actorName: actor.name,
          actorVersion: actor.version,
          identity: memberClaims.identity,
        }),
      ),
    );
    const socketLocks = () =>
      runInDurableObject(memberRepo, (_, { storage }) =>
        Array.from(
          storage.kv.list<{ serviceSessionLock: typeof memberLock }>({
            prefix: 'service-session/',
          }),
          ([, { serviceSessionLock }]) => ({
            modelNames: Object.keys(serviceSessionLock.models),
            contractNames: Object.keys(serviceSessionLock.contracts),
            actorVersion: serviceSessionLock.actorVersion,
            serviceVersion: serviceSessionLock.serviceVersion,
          }),
        ),
      );
    const fullLock = {
      modelNames: ['reservation'],
      contractNames: [],
      actorVersion: actor.version,
      serviceVersion,
    };
    if (serviceVersion === 1) {
      expect(await socketLocks()).toEqual(
        expect.arrayContaining([fullLock, { ...fullLock, modelNames: [] }]),
      );
      expect(await socketLocks()).toHaveLength(2);
      await evictDurableObject(memberRepo, { webSockets: 'hibernate' });
    }
    first.socket.close();
    if (serviceVersion === 1) {
      await expect.poll(socketLocks, { timeout: 5000 }).toEqual([fullLock]);
    }

    const granted = await source.executeDirectCommand({
      command: {
        ...address,
        origin: 'direct',
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_member',
          expiresAt: 100,
        }),
      },
    });
    expect(granted.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
    const withdrawn = await source.executeDirectCommand({
      command: {
        ...address,
        origin: 'direct',
        commandName: 'removeReservation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId: 'rsv_member' }),
      },
    });
    expect(withdrawn.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
    await expect
      .poll(() => second.frames.at(-1))
      .toMatchObject({
        type: 'recovery-required',
        serviceIndex: 2,
      });

    const later = await source.executeDirectCommand({
      command: {
        ...address,
        origin: 'direct',
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_unrelated',
          expiresAt: 200,
        }),
      },
    });
    expect(later.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
    await expect
      .poll(() => second.frames.at(-1))
      .toMatchObject({
        type: 'recovery-required',
        serviceIndex: 3,
      });

    const acknowledged = () =>
      systemRepo.readServiceActorSubscriptionProgress({
        systemId: key.systemId,
        ...address,
        actorName: actor.name,
        identityKey: '{"id":"rsv_member"}',
      });
    await expect.poll(acknowledged).toEqual([3]);
    second.socket.close();
    if (serviceVersion === 1) {
      await expect.poll(socketLocks, { timeout: 5000 }).toEqual([]);
    }
    const offline = await source.executeDirectCommand({
      command: {
        ...address,
        origin: 'direct',
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_afterClose',
          expiresAt: 300,
        }),
      },
    });
    expect(offline.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
    await expect.poll(acknowledged).toEqual([4]);
  },
  20000,
);

it.each([
  { type: 'subscribeHistory', afterActorCommandIndex: 0 },
  { type: 'unsubscribeHistory' },
])('rejects the retired Service socket frame $type', async request => {
  const client = await openSocket();
  await expect
    .poll(() => client.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  client.socket.send(JSON.stringify(resume));
  await expect.poll(() => client.frames.at(-1)?.type).toBe('recovery-required');
  const frameCount = client.frames.length;
  client.socket.send(JSON.stringify(request));
  await expect.poll(() => client.closeCode).toBe(4003);
  expect(client.closeReason).toBe('state-required');
  expect(client.frames.slice(frameCount)).toEqual([
    { type: 'state-required', reason: 'connection-state-invalid' },
  ]);
});

it('rejects a resume for a different Node than the spent ticket', async () => {
  const state = await openSocket();
  await expect
    .poll(() => state.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  state.socket.send(JSON.stringify({ ...resume, nodeId: 'node_other' }));
  await expect.poll(() => state.closeCode).toBe(4003);
  expect(state.frames.slice(2)).toEqual([
    { type: 'state-required', reason: 'node-identity-mismatch' },
  ]);
});

it('recovers a committed add-and-remove batch after a lost socket wake', async () => {
  const actor =
    system.services.reservations.releases[1].actors.socketBatchViewer;
  const batchKey = {
    ...sourceKey,
    actorName: actor.name,
    actorVersion: actor.version,
  };
  const batchRepo = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(serviceActorVersionRepoNameUtils.makeName(batchKey)),
  );
  const batchLock = makeServiceSessionLock({
    ...release,
    actorName: actor.name,
    actorVersion: actor.version,
    kind: 'service',
    identity: actor.authentication.identity,
    sessionName: 'viewer',
    claimsSchema: actor.claimsSchema,
    contracts: actor.contracts,
    models: actor.exposedModels,
    modelNames: ['reservation'],
  });
  const client = await openSocket({ serviceSessionLock: batchLock });
  await expect
    .poll(() => client.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  client.socket.send(JSON.stringify(resume));
  await expect
    .poll(() => client.frames.at(-1))
    .toEqual({
      type: 'recovery-required',
      ...genesis,
    });
  client.socket.send(
    JSON.stringify({
      type: 'readResourceChanges',
      request: { afterIndex: null },
    }),
  );
  await expect.poll(() => client.frames.at(-1)?.type).toBe('resourcePage');
  const base = client.frames.at(-1);
  if (base?.type !== 'resourcePage' || base.page.checkpoint === null) {
    expect.fail('Expected the complete initial checkpoint');
  }

  const chain = Effect.runSync(getLocalServiceVersionChain({ key: sourceKey }));
  await expect
    .poll(
      () =>
        systemRepo.readServiceActorSubscriptionProgress({
          systemId: key.systemId,
          ...release,
          actorName: actor.name,
          identityKey: JSON.stringify(claims.identity),
        }),
      { timeout: 6000 },
    )
    .toEqual([0]);
  // Hold Chain delivery while the test commits both positions in one Actor batch.
  using heldDelivery = vi
    .spyOn(
      ServiceActorVersionRepo.prototype,
      'actorVersionRepoFanoutSubscriber',
    )
    .mockImplementation(() => {
      throw new Error('Held Actor delivery');
    });

  const commands = [
    {
      commandName: 'createReservation',
      payload: { reservationId: claims.identity.userId, expiresAt: 2000 },
    },
    {
      commandName: 'removeReservation',
      payload: { reservationId: claims.identity.userId },
    },
  ];
  const admittedIds: string[] = [];
  for (const [offset, { commandName, payload }] of commands.entries()) {
    const pushIndex = offset + 1;
    client.socket.send(
      JSON.stringify({
        type: 'pushServiceCommand',
        command: {
          ...viewer,
          actorName: actor.name,
          actorVersion: actor.version,
          commandName,
          contractVersion: 1,
          payload: JSON.stringify(payload),
          sessionId: 'sesn_batch',
          sessionIndex: pushIndex,
          pushIndex,
        },
      }),
    );
    const admission = () => {
      const frame = client.frames.find(
        frame =>
          frame.type === 'serviceCommandAdmission' &&
          frame.pushIndex === pushIndex,
      );
      return frame?.type === 'serviceCommandAdmission'
        ? frame.admission
        : undefined;
    };
    await expect
      .poll(admission, { timeout: 6000 })
      .toMatchObject({ _tag: 'Admitted' });
    const admitted = admission();
    if (admitted?._tag !== 'Admitted') {
      expect.fail('Missing successful admission');
    }
    admittedIds.push(admitted.id);
  }
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  const rows: IEvaluatedServiceCommand[] = [];
  for (const serviceIndex of [1, 2]) {
    await expect
      .poll(() => chain.getEvaluatedCommand({ serviceIndex }), {
        timeout: 8000,
      })
      .toMatchObject({
        result: {
          _tag: 'Success',
          success: { id: admittedIds[serviceIndex - 1], origin: 'session' },
        },
      });
    const { result } = await chain.getEvaluatedCommand({ serviceIndex });
    if (result._tag !== 'Success' || result.success?.origin !== 'session') {
      expect.fail('Expected the archived Session evaluation');
    }
    expect(result.success.outcome._tag).toBe('Success');
    expect(result.success.operations).toMatchObject([
      {
        operationName: serviceIndex === 1 ? 'create' : 'delete',
        resourceId: claims.identity.userId,
      },
    ]);
    rows.push(result.success);
  }
  const finalHash = rows[1]!.dispositionChainHash;
  const afterResume = client.frames.length;

  // Commit without the live wake, then let alarm recovery inspect the
  // retained projection head against the hibernating socket attachment.
  await runInDurableObject(batchRepo, instance =>
    config.managedRuntime.runPromise(
      instance.repoAlarms.commitWithRecovery(
        applyEvaluatedCommands({ key: batchKey, db: instance.db, rows }),
      ),
    ),
  );
  await evictDurableObject(batchRepo, { webSockets: 'hibernate' });
  await runDurableObjectAlarm(batchRepo);
  heldDelivery.mockRestore();
  const checkpoint = { serviceIndex: 2, dispositionChainHash: finalHash };
  await expect
    .poll(() => client.frames.slice(afterResume))
    .toEqual([{ type: 'recovery-required', ...checkpoint }]);
  client.socket.send(
    JSON.stringify({
      type: 'readResourceChanges',
      request: {
        afterIndex: 0,
        dispositionChainHash: genesis.dispositionChainHash,
        view: base.page.view,
      },
    }),
  );
  await expect
    .poll(() => client.frames.at(-1))
    .toMatchObject({
      type: 'resourcePage',
      page: { checkpoint, rows: [], cursor: null },
    });
  expect((await readOutcomes(client, 2)).resolutions).toMatchObject(
    rows.map(({ outcome }, index) => ({
      id: admittedIds[index],
      pushIndex: index + 1,
      serviceIndex: index + 1,
      outcome,
    })),
  );
}, 20_000);

it('keeps the same Service push retryable while application access is pending', async () => {
  const live = await openSocket();
  await expect
    .poll(() => live.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  live.socket.send(JSON.stringify(resume));
  await expect.poll(() => live.frames.at(-1)?.type).toBe('recovery-required');
  const upgrade = await issueUpgrade();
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
      sessionId: 'sesn_writer',
      sessionIndex: 1,
      pushIndex: 1,
      commandName: 'renewSelectedReservation',
      contractVersion: 1,
      payload: '{}',
    },
  });
  live.socket.send(push);
  expect((await systemRepo.fetch(upgrade)).status).toBe(503);
  expect((await systemRepo.fetch(upgrade)).status).toBe(401);
  await expect.poll(() => live.closeCode).toBe(1011);
  expect(live.closeReason).toBe('session-access-unavailable');
  expect(live.frames.at(-1)?.type).toBe('recovery-required');

  expect((await source.getServiceCommand({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  pending.mockRestore();
  const retry = await openSocket();
  await expect
    .poll(() => retry.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  retry.socket.send(JSON.stringify(resume));
  await expect.poll(() => retry.frames.at(-1)?.type).toBe('recovery-required');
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
  const live = await openSocket();
  const waiting = await openSocket();
  for (const socket of [live, waiting]) {
    await expect
      .poll(() => socket.frames.at(-1)?.type, { timeout: 6000 })
      .toBe('ready');
  }
  live.socket.send(JSON.stringify(resume));
  await expect.poll(() => live.frames.at(-1)?.type).toBe('recovery-required');
  const upgrade = await issueUpgrade();
  const revoked = await source.executeDirectCommand({
    command: {
      ...release,
      origin: 'direct',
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
    success: { _tag: 'Success' },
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
  expect((await systemRepo.fetch(upgrade)).status).toBe(401);
  expect(await readTickets()).toEqual([]);
  expect((await session.getSnapshot(snapshotRequest)).result).toMatchObject(
    denied,
  );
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
    commandName: 'renewSelectedReservation',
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
          origin: 'direct',
          ...actorIdentity,
          claims,
          commandName: 'renewSelectedReservation',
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
  for (const socket of [waiting, live]) {
    await expect.poll(() => socket.closeCode).toBe(4003);
    expect(socket.closeReason).toBe('session-access-revoked');
    expect(notifications(socket).slice(1)).toEqual([]);
  }
});

it('announces the checkpoint committed between ready and resume before the first socket push', async () => {
  const client = await openSocket();
  const { socket, frames } = client;
  await expect.poll(() => frames.at(-1)?.type, { timeout: 6000 }).toBe('ready');
  const admitted = await source.executeDirectCommand({
    command: {
      ...release,
      origin: 'direct',
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: claims.identity.userId,
        expiresAt: 60_000,
      }),
    },
  });
  expect(admitted.result._tag).toBe('Success');
  await expect
    .poll(() =>
      runInDurableObject(
        repo,
        instance =>
          instance.db.select().from(instance.schema.materializationHead).get()
            ?.serviceIndex,
      ),
    )
    .toBe(1);
  expect(frames.map(frame => frame.type)).toEqual(['initializing', 'ready']);
  socket.send(JSON.stringify(resume));
  await expect
    .poll(() => notifications(client))
    .toMatchObject([{ serviceIndex: 1 }]);
  expect(await readResources(client)).toMatchObject({
    checkpoint: { serviceIndex: 1 },
    rows: [{ resourceId: claims.identity.userId, deleted: false }],
  });
  socket.send(
    JSON.stringify({
      type: 'pushServiceCommand',
      command: {
        ...viewer,
        claims: { ...claims, expiresAt: 1 },
        sessionId: 'sesn_writer',
        sessionIndex: 1,
        pushIndex: 1,
        commandName: 'renewSelectedReservation',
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

    expect(await readTickets()).toEqual([]);
  },
);

it('withholds the ticket when the Service initializer commits a failure', async () => {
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
      origin: 'initialization',
      actorName: authenticatedActor.actorName,
      actorVersion: authenticatedActor.actorVersion,
      outcome: {
        _tag: 'Failure',
        failure: { code: 'reservation-create-refused' },
      },
    },
  });
});

it('provisions a read-only Service Session as the declaring Actor on fresh open', async () => {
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
    credentials: { token: 'untimed-provision' },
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
      origin: 'initialization',
      actorName: authenticatedActor.actorName,
      actorVersion: authenticatedActor.actorVersion,
      commandName: 'createReservation',
      contractVersion: 1,
    },
  });
});

it('authenticates a notes-only Service Session and restores its socket without the reservation model', async () => {
  const api = serviceApi();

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
        'x-zerospin-admission': JSON.stringify(admission),
        'x-zerospin-service-name': 'forged',
        'x-zerospin-service-version': '2',
        'x-zerospin-session-name': 'forged',
        'x-zerospin-claims': JSON.stringify({ role: 'writer' }),
        'x-zerospin-producer': JSON.stringify('node_forged'),
        'x-zerospin-service-session-lock': '{}',
        'x-zerospin-origin': JSON.stringify({ origin: 'direct' }),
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
  await expect
    .poll(() => connection.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  expect((await session.getSnapshot(snapshotRequest)).result).toMatchObject({
    _tag: 'Success',
    success: {
      ...authenticatedViewer,
      claims: issued.result.success.claims,
      serviceIndex: 0,
      resources: [],
    },
  });
  await evictDurableObject(authenticatedRepo, { webSockets: 'hibernate' });
  connection.socket.send(
    JSON.stringify({ ...resume, nodeId: 'node_authenticated' }),
  );
  await expect
    .poll(() => connection.frames.at(-1)?.type)
    .toBe('recovery-required');
  expect(await readTickets()).toEqual([]);
  expect((await systemRepo.fetch(request)).status).toBe(401);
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
  },
);

it.each([
  ['wrong service', { serviceName: 'other' }],
  ['wrong release', { serviceVersion: 2 }],
  ['wrong Actor', { serviceSessionLock: { ...lock, actorName: 'other' } }],
  ['wrong Actor version', { serviceSessionLock: { ...lock, actorVersion: 2 } }],
  [
    'unselected dependency',
    { serviceSessionLock: { ...lock, models: {} } },
    'service-session-lock-unsupported',
  ],
  [
    'wrong contract version',
    { serviceSessionLock: { ...lock, contracts: secondLock.contracts } },
    'service-session-lock-unsupported',
  ],
  [
    'wrong identity',
    { claims: { ...claims, identity: { userId: 'rsv_other' } } },
  ],
  ['invalid claims', { claims: { ...claims, claims: { role: 1 } } }],
  ['empty producer', { nodeId: '' }],
] as const)(
  'refuses a ticket for %s',
  async (_, change, code: string = 'session-websocket-admission-invalid') => {
    const reply = await systemRepo.createSessionWebSocketTicket({
      admission: { ...admission, ...change },
    });
    expect(reply.result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await readTickets()).toEqual([]);
  },
);

const secondContract = secondLock.contracts.renewSelectedReservation!;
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
    contracts: { renewSelectedReservation: { ...secondContract, version: 99 } },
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
    const { socket, frames } = await openSocket();
    await expect
      .poll(() => frames.at(-1)?.type, { timeout: 6000 })
      .toBe('ready');
    socket.send(JSON.stringify(resume));
    await expect.poll(() => frames.at(-1)?.type).toBe('recovery-required');
    const command = {
      ...viewer,
      commandName: 'renewSelectedReservation',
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
  const full = await openSocket();
  const empty = await openSocket({
    serviceSessionLock: emptyLock,
    nodeId: null,
  });
  const secondRelease = { serviceVersion: 2, serviceSessionLock: secondLock };
  const second = await openSocket({
    ...secondRelease,
    nodeId: 'node_capability_two',
  });
  const peer = await openSocket({
    ...secondRelease,
    nodeId: 'node_capability_peer',
  });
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
      .toBe('recovery-required');
  }
  await evictDurableObject(repo, { webSockets: 'hibernate' });
  const command = {
    commandName: 'renewSelectedReservation',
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
  expect((await source.executeCommandsThrough(3)).result).toMatchObject({
    _tag: 'Success',
  });
  for (const [client, index] of [
    [full, 1],
    [second, 2],
    [peer, 3],
  ] as const) {
    await expect
      .poll(() => notifications(client).at(-1)?.serviceIndex, { timeout: 6000 })
      .toBe(3);
    expect(
      (await readOutcomes(client, 3)).resolutions.map(row => row.serviceIndex),
    ).toEqual([index]);
  }
});

function notifications({ frames }: IJoinedSocket) {
  return frames.filter(frame => frame.type === 'recovery-required');
}

async function readResources({ socket, frames }: IJoinedSocket) {
  const offset = frames.length;
  socket.send(
    JSON.stringify({
      type: 'readResourceChanges',
      request: { afterIndex: null },
    }),
  );
  const reply = () =>
    frames
      .slice(offset)
      .find(
        frame =>
          frame.type === 'resourcePage' || frame.type === 'recovery-failed',
      );
  await expect
    .poll(reply, { timeout: 6000 })
    .toMatchObject({ type: 'resourcePage' });
  const frame = reply();
  if (frame?.type !== 'resourcePage') {
    expect.fail('Expected Service resource page');
  }
  return frame.page;
}

async function readOutcomes(
  { socket, frames }: IJoinedSocket,
  through: number,
) {
  const offset = frames.length;
  socket.send(
    JSON.stringify({ type: 'readPushResolutions', afterPushIndex: 0, through }),
  );
  const reply = () =>
    frames
      .slice(offset)
      .find(
        frame =>
          frame.type === 'pushResolutions' || frame.type === 'recovery-failed',
      );
  await expect
    .poll(reply, { timeout: 6000 })
    .toMatchObject({ type: 'pushResolutions' });
  const frame = reply();
  if (frame?.type !== 'pushResolutions') {
    expect.fail('Expected Service push resolutions');
  }
  return frame.page;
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
  const bob = { ...claims, identity: { userId: 'rsv_bob' } };
  for (const [index, facts, payload] of [
    [0, claims, success],
    [1, bob, success],
    [null, claims, failure],
  ] as const) {
    if (index !== null) {
      const admitted = await source.admitFromServiceNode({
        commands: [commands[index]!],
      });
      expect(admitted.result).toMatchObject({
        _tag: 'Success',
        success: [{ _tag: 'Admitted' }],
      });
    }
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

  const expected = [];
  for (const [serviceIndex, pushIndex, tag] of [
    [1, 1, 'Success'],
    [3, 2, 'Failure'],
  ] as const) {
    const { result } = await source.getServiceCommand({ serviceIndex });
    if (
      result._tag === 'Failure' ||
      result.success?.origin !== 'session' ||
      !result.success.outcome
    ) {
      expect.fail('Missing original Service outcome');
    }
    expect(result.success.outcome._tag).toBe(tag);
    expected.push({
      id: result.success.id,
      serviceIndex,
      pushIndex,
      outcome: result.success.outcome,
    });
  }

  const client = await openSocket({ serviceSessionLock: recoveryLock });
  const peerNode = 'node_peer';
  const peer = await openSocket({ nodeId: peerNode });
  await evictDurableObject(repo, { webSockets: 'hibernate' });
  for (const [connection, nodeId] of [
    [client, viewer.nodeId],
    [peer, peerNode],
  ] as const) {
    await expect
      .poll(() => connection.frames.at(-1)?.type, { timeout: 6000 })
      .toBe('ready');
    connection.socket.send(JSON.stringify({ ...resume, nodeId }));
    await expect
      .poll(() => notifications(connection).at(-1)?.serviceIndex, {
        timeout: 6000,
      })
      .toBe(5);
  }
  expect(await readOutcomes(client, 5)).toMatchObject({
    hasMore: false,
    resolutions: expected,
  });
  expect((await readOutcomes(peer, 5)).resolutions).toEqual([]);
}, 20000);

it('filters Service resource pages by model lock and resolves only the pushing Node', async () => {
  const reader = await openSocket({ serviceSessionLock: recoveryLock });
  const editor = await openSocket({
    claims: { ...claims, expiresAt: Date.UTC(2100, 0, 1) },
    serviceSessionLock: recoveryLock,
  });
  const otherNode = await openSocket({ nodeId: 'node_other' });
  const empty = await openSocket({
    serviceSessionLock: emptyLock,
    nodeId: 'node_empty',
  });
  for (const client of [reader, editor, otherNode, empty]) {
    const { socket, frames } = client;
    await expect
      .poll(() => frames.at(-1)?.type, { timeout: 6000 })
      .toBe('ready');
    socket.send(
      JSON.stringify(
        client === otherNode
          ? { ...resume, nodeId: 'node_other' }
          : client === empty
            ? { ...resume, nodeId: 'node_empty' }
            : resume,
      ),
    );
    await expect.poll(() => frames.at(-1)?.type).toBe('recovery-required');
  }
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
      origin: 'direct',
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
    success: { origin: 'direct', outcome: { _tag: 'Success' } },
  });
  for (const client of [reader, editor, otherNode, empty]) {
    await expect
      .poll(() => notifications(client).at(-1)?.serviceIndex, { timeout: 6000 })
      .toBe(4);
  }
  expect(await readResources(reader)).toMatchObject({
    checkpoint: { serviceIndex: 4 },
    rows: [
      { modelName: 'reservation', resourceId: 'rsv_selected', deleted: false },
    ],
  });
  expect(await readResources(empty)).toMatchObject({
    checkpoint: { serviceIndex: 4 },
    rows: [],
  });
  for (const own of [reader, editor]) {
    const page = await readOutcomes(own, 4);
    expect(page.resolutions).toMatchObject([
      { pushIndex: 1, outcome: { _tag: 'Success' } },
      {
        pushIndex: 2,
        outcome: {
          _tag: 'Failure',
          failure: { code: 'operation-row-not-found' },
        },
      },
      {
        pushIndex: 3,
        outcome: {
          _tag: 'Failure',
          failure: { code: 'reservation-work-refused' },
        },
      },
    ]);
  }
  expect((await readOutcomes(otherNode, 4)).resolutions).toEqual([]);
  expect((await readOutcomes(empty, 4)).resolutions).toEqual([]);
}, 20000);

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
  models: employeeActor.exposedModels,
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
    expiresAt: Infinity,
  });
  const error = await Effect.runPromise(
    Effect.flip(
      employee.reviewProbeObservation({
        reservationId: 'rsv_red',
        approved: false,
      }),
    ),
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
    Effect.flip(
      unbounded.reviewProbeObservation({
        reservationId: 'rsv_red',
        approved: false,
      }),
    ),
  );
  expect(error).toMatchObject({ code: 'identity-result-invalid' });
  expect((await source.getServiceCommand({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  const alice = reservations.actors.employee({ credentials: 'alice' });
  const outcome = await Effect.runPromise(
    alice.reviewProbeObservation({ reservationId: 'rsv_red', approved: false }),
  );
  expect(outcome).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'fixture-continuation-failed' },
  });
  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      claims: { identity: { employee: 'alice' } },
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
    };
    const view = env.SERVICE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(
        serviceActorVersionRepoNameUtils.makeName({
          ...address,
          identity: result.success.claims.identity,
        }),
      ),
    );
    await runDurableObjectAlarm(view);
    await expect
      .poll(() => socket.frames.at(-1)?.type, { timeout: 6000 })
      .toBe('ready');
    socket.socket.send(
      JSON.stringify({ ...resume, nodeId: 'node_' + employee }),
    );
    await expect
      .poll(() => socket.frames.at(-1)?.type)
      .toBe('recovery-required');
    readers.push({
      employee,
      session,
      socket,
      claims: result.success.claims,
    });
  }

  const [alice, bob] = readers;
  if (!alice || !bob) expect.fail('Missing employees');
  alice.socket.socket.send(
    JSON.stringify({
      type: 'pushServiceCommand',
      command: {
        ...release,
        ...employeeSelection,
        claims: alice.claims,
        sessionName: 'employees',
        nodeId: 'node_alice',
        sessionId: 'sesn_alice',
        sessionIndex: 1,
        pushIndex: 1,
        commandName: 'reviewProbeObservation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId: 'rsv_red', approved: false }),
      },
    }),
  );
  await expect
    .poll(
      () =>
        alice.socket.frames.find(
          frame => frame.type === 'serviceCommandAdmission',
        ),
      { timeout: 6000 },
    )
    .toBeDefined();
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  for (const { employee, session, socket } of readers) {
    await expect
      .poll(() => notifications(socket).at(-1)?.serviceIndex, { timeout: 6000 })
      .toBe(1);
    const own = employee === 'alice';
    const { resolutions } = await readOutcomes(socket, 1);
    expect(resolutions).toMatchObject(
      own
        ? [
            {
              pushIndex: 1,
              outcome: {
                _tag: 'Failure',
                failure: { code: 'fixture-continuation-failed' },
              },
            },
          ]
        : [],
    );
    const { result } = await session.createWebSocketTicket({
      args: [{ serviceVersion: 1 }],
      traceContext: null,
    });
    if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
    const replay = await openEmployeeSocket(result.success.ticket);
    await expect
      .poll(() => replay.frames.at(-1)?.type, { timeout: 6000 })
      .toBe('ready');
    replay.socket.send(
      JSON.stringify({ ...resume, nodeId: 'node_' + employee }),
    );
    await expect
      .poll(() => notifications(replay).at(-1)?.serviceIndex, { timeout: 6000 })
      .toBe(1);
    expect((await readOutcomes(replay, 1)).resolutions).toEqual(resolutions);
    replay.socket.close();
  }
  const bobTicket = await bob.session.createWebSocketTicket({
    args: [{ serviceVersion: 1 }],
    traceContext: null,
  });
  if (bobTicket.result._tag === 'Failure') {
    expect.fail(JSON.stringify(bobTicket.result));
  }
  const borrowedSocket = await openEmployeeSocket(
    bobTicket.result.success.ticket,
  );
  await expect
    .poll(() => borrowedSocket.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  borrowedSocket.socket.send(
    JSON.stringify({ ...resume, nodeId: 'node_alice' }),
  );
  await expect.poll(() => borrowedSocket.closeCode).toBe(4003);
  expect(borrowedSocket.frames.slice(2)).toEqual([
    { type: 'state-required', reason: 'node-identity-mismatch' },
  ]);
  const created = await source.executeDirectCommand({
    command: {
      ...release,
      origin: 'direct',
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_red', expiresAt: 12345 }),
    },
  });
  expect(created.result).toMatchObject({
    _tag: 'Success',
    success: { _tag: 'Success' },
  });
  for (const { employee, socket } of readers) {
    if (employee === 'bob') {
      await expect.poll(() => socket.closeCode).toBe(4003);
      expect(socket.closeReason).toBe('session-access-revoked');
      expect(notifications(socket).at(-1)?.serviceIndex).toBe(1);
      continue;
    }
    await expect
      .poll(() => notifications(socket).at(-1)?.serviceIndex, { timeout: 6000 })
      .toBe(2);
    const page = await readResources(socket);
    expect(page.rows).toMatchObject(
      employee === 'alice' ? [{ resourceId: 'rsv_red', deleted: false }] : [],
    );
    expect(JSON.stringify(page)).not.toMatch(
      /expiresAt|private-role|permission|reservationNote|pushIndex/,
    );
  }
}, 20000);

async function reservationReader(
  serviceVersion: 1 | 2,
  nodeId: string,
  reservationId: string,
) {
  const actor =
    system.services.reservations.releases[serviceVersion].actors.booker;
  const serviceSessionLock = makeServiceSessionLock({
    ...release,
    serviceVersion,
    kind: 'service',
    sessionName: 'bookings',
    actorName: actor.name,
    actorVersion: actor.version,
    identity: actor.authentication.identity,
    claimsSchema: actor.claimsSchema,
    models: { reservation: reservationV1 },
    modelNames: ['reservation'],
    contracts: actor.contracts,
  });
  const authorize = (
    gateway: ReturnType<typeof newSyncRpcSession<GatewayApi>>,
  ) =>
    gateway
      .service({
        publishableKey: 'pk_dev',
        systemName: system.name,
        name: release.serviceName,
        version: serviceVersion,
      })
      .admit({
        actorName: actor.name,
        actorVersion: actor.version,
        credentials: reservationId,
      })
      .authorize({ sessionName: 'bookings', serviceSessionLock });
  using ticket = newSyncRpcSession<GatewayApi>(url);
  const { result } = await authorize(ticket).createWebSocketTicket({
    args: [{ serviceVersion }],
    traceContext: null,
  });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
  const client = observe(
    await systemRepo.fetch(
      new Request(
        `https://system/ws-service-session-commands?ticket=${result.success.ticket}`,
        { headers: { Upgrade: 'websocket' } },
      ),
    ),
  );
  await expect
    .poll(() => client.frames.at(-1)?.type, { timeout: 6000 })
    .toBe('ready');
  using read = newSyncRpcSession<GatewayApi>(url);
  const snapshot = (await authorize(read).getSnapshot(snapshotRequest)).result;
  if (snapshot._tag === 'Failure') expect.fail(JSON.stringify(snapshot));
  const address = {
    ...release,
    serviceVersion,
    actorName: actor.name,
    actorVersion: actor.version,
    claims: result.success.claims,
    sessionName: 'bookings',
    nodeId,
  };
  return {
    client,
    authorize,
    address,
    reservationId,
    snapshot: snapshot.success,
  };
}

it.each([false, true])(
  'recovers release-and-Node-specific reservation outcomes with Bob interleaved: %s',
  async interleave => {
    routeServiceHttp();
    const alice = 'rsv_alice';
    const aliceV1 = await reservationReader(1, 'node_a', alice);
    expect(aliceV1.snapshot).toMatchObject({ ...genesis, resources: [] });
    const bob = interleave
      ? await reservationReader(1, 'node_bob', 'rsv_bob')
      : undefined;
    const steps = [
      ['a', 'createReservation', 1, 1],
      ['a', 'createReservation', -2, 2],
      ['a', 'extendReservation', 3, 3],
      ...(bob ? [['bob', 'createReservation', 9, 1] as const] : []),
      ['b', 'extendReservation', 10, 1],
      ['a', 'extendReservation', 5, 4],
    ] as const;
    const commands = [];
    const refusal = { code: 'reservation-create-refused' };
    let aliceV2: typeof aliceV1 | undefined;
    const readers = bob ? [aliceV1, bob] : [aliceV1];
    for (const [
      index,
      [node, commandName, expiresAt, pushIndex],
    ] of steps.entries()) {
      if (index === 3) {
        aliceV2 = await reservationReader(2, 'node_b', alice);
        expect(aliceV2.snapshot).toMatchObject({
          serviceIndex: 3,
          resources: [{ id: alice, expiresAt: 3 }],
        });
        readers.push(aliceV2);
      }
      for (const { client, address, snapshot } of readers) {
        if (snapshot.serviceIndex !== index) continue;
        const { serviceIndex, dispositionChainHash } = snapshot;
        client.socket.send(
          JSON.stringify({ ...resume, nodeId: address.nodeId }),
        );
        await expect
          .poll(() => client.frames.at(-1))
          .toMatchObject({
            type: 'recovery-required',
            serviceIndex,
            dispositionChainHash,
          });
      }
      const reader = { a: aliceV1, b: aliceV2, bob }[node];
      if (!reader) expect.fail('Missing Session');
      const payload = { reservationId: reader.reservationId, expiresAt };
      const command = {
        ...reader.address,
        commandName,
        contractVersion: reader.address.serviceVersion,
        sessionId: 'sesn_' + node,
        sessionIndex: pushIndex,
        pushIndex,
        payload: JSON.stringify(payload),
      };
      reader.client.socket.send(
        JSON.stringify({ type: 'pushServiceCommand', command }),
      );
      const serviceIndex = index + 1;
      const findAdmission = () =>
        reader.client.frames.find(
          frame =>
            frame.type === 'serviceCommandAdmission' &&
            frame.pushIndex === pushIndex,
        );
      await expect.poll(findAdmission, { timeout: 6000 }).toBeDefined();
      const admission = findAdmission();
      expect(
        (await source.executeCommandsThrough(serviceIndex)).result._tag,
      ).toBe('Success');
      await expect
        .poll(() => notifications(reader.client).at(-1)?.serviceIndex, {
          timeout: 6000,
        })
        .toBe(serviceIndex);
      if (
        admission?.type !== 'serviceCommandAdmission' ||
        admission.admission._tag !== 'Admitted'
      ) {
        expect.fail('Missing admission');
      }
      commands.push({
        id: admission.admission.id,
        serviceIndex,
        serviceVersion: command.serviceVersion,
        contractVersion: command.contractVersion,
        commandName,
        sessionId: command.sessionId,
        sessionIndex: pushIndex,
        payload,
        outcome:
          serviceIndex === 2
            ? { _tag: 'Failure', failure: refusal }
            : { _tag: 'Success' },
      });
    }

    for (const { client, address, reservationId } of readers) {
      await expect
        .poll(() => notifications(client).at(-1)?.serviceIndex, {
          timeout: 6000,
        })
        .toBe(steps.length);
      const { resolutions } = await readOutcomes(client, steps.length);
      const own = commands.filter(
        command =>
          command.payload.reservationId === reservationId &&
          command.serviceVersion === address.serviceVersion,
      );
      expect(resolutions).toMatchObject(
        own.map(command => ({
          id: command.id,
          serviceIndex: command.serviceIndex,
          pushIndex: command.sessionIndex,
          outcome: command.outcome,
        })),
      );
      expect((await readResources(client)).rows).toMatchObject([
        { resourceId: reservationId, deleted: false },
      ]);
    }
  },
  25_000,
);

it('keeps v2 live when v1 cannot authorize delivery for the same Service Actor identity', async () => {
  routeServiceHttp();
  const reservationId = 'rsv_alice';
  const aliceV1 = await reservationReader(1, 'node_a', reservationId);
  const aliceV2 = await reservationReader(2, 'node_b', reservationId);
  for (const { client, address } of [aliceV1, aliceV2]) {
    client.socket.send(JSON.stringify({ ...resume, nodeId: address.nodeId }));
    await expect
      .poll(() => client.frames.at(-1)?.type)
      .toBe('recovery-required');
  }
  // The test runner hosts v1. The v2 Worker checks its own policy.
  vi.spyOn(
    ServiceVersionRepo.prototype,
    'checkSessionAccess',
  ).mockResolvedValue(
    await Effect.runPromise(
      makeWorkerRpcEnvelope(makeZerospinError('owner-release-not-ready')),
    ),
  );
  const { client, address } = aliceV2;
  client.socket.send(
    JSON.stringify({
      type: 'pushServiceCommand',
      command: {
        ...address,
        commandName: 'createReservation',
        contractVersion: 1,
        sessionId: 'sesn_b',
        sessionIndex: 1,
        pushIndex: 1,
        payload: JSON.stringify({ reservationId, expiresAt: 1 }),
      },
    }),
  );
  await expect
    .poll(
      () =>
        client.frames.find(frame => frame.type === 'serviceCommandAdmission'),
      { timeout: 6000 },
    )
    .toBeDefined();
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect.poll(() => aliceV1.client.closeCode).toBe(1011);
  expect(aliceV1.client.closeReason).toBe('session-access-unavailable');
  expect(aliceV1.client.frames.at(-1)?.type).toBe('recovery-required');
  await expect
    .poll(() => notifications(client).at(-1)?.serviceIndex, { timeout: 6000 })
    .toBe(1);
  expect((await readOutcomes(client, 1)).resolutions).toMatchObject([
    { serviceIndex: 1, pushIndex: 1 },
  ]);
  expect((await readResources(client)).rows).toMatchObject([
    { resourceId: reservationId },
  ]);
  expect(client.socket.readyState).toBe(WebSocket.OPEN);
}, 20000);
