import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import type { IServiceSocketServerMessage } from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ServiceActorChain } from '../../src/ServiceActorChain/ServiceActorChain.ts';
import { ServiceActorVersionArchive } from '../../src/ServiceActorVersionArchive/ServiceActorVersionArchive.ts';
import { serviceActorVersionArchiveNameUtils } from '../../src/ServiceActorVersionArchive/serviceActorVersionArchiveName.ts';
import { appendExposedCommands } from '../../src/ServiceActorVersionChain/appendExposedCommands.ts';
import type { IServiceConnectionState } from '../../src/ServiceActorVersionChain/connectionState.ts';
import { type ServiceActorVersionChain } from '../../src/ServiceActorVersionChain/ServiceActorVersionChain.ts';
import { serviceActorVersionChainNameUtils } from '../../src/ServiceActorVersionChain/serviceActorVersionChainName.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { serviceChainNameUtils } from '../../src/ServiceChain/serviceChainName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import type { IServiceExposedPublication } from '../../src/serviceProjection/serviceProjectionDbConfig.ts';
import { EvaluatedServiceCommandSchema } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { serviceVersionChainNameUtils } from '../../src/ServiceVersionChain/serviceVersionChainName.ts';
import {
  configureAuthoredWorker,
  getAuthoredSystemSpecHash,
  requireAuthoredWorkerConfig,
} from '../../src/workerConfiguration/workerConfiguration.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { system } from './system.ts';

const key = {
  systemId: getInstanceSystemId(),
  serviceName: 'reservations',
  serviceVersion: 1,
  actorName: 'capabilityViewer',
  actorVersion: 1,
  projection: { userId: 'rsv_selected' },
};
const claims = { identity: key.projection, claims: { role: 'reader' } };
const actor = system.services.reservations.releases[1].actors.capabilityViewer;
const lock = makeServiceSessionLock({
  identity: actor.authentication.identity,
  kind: 'service',
  serviceName: key.serviceName,
  serviceVersion: 1,
  actorName: key.actorName,
  actorVersion: 1,
  sessionName: 'viewer',
  claimsSchema: actor.claimsSchema,
  contracts: { probeCapability: actor.contracts.probeCapability },
  models: { reservation },
  modelNames: ['reservation'],
});
const headers = {
  Upgrade: 'websocket',
  'x-zerospin-service-name': key.serviceName,
  'x-zerospin-service-version': '1',
  'x-zerospin-session-name': 'viewer',
  'x-zerospin-service-session-lock': JSON.stringify(lock),
  'x-zerospin-claims': JSON.stringify(claims),
  'x-zerospin-producer': JSON.stringify('node_prefix'),
};
const resources = makeDrizzleSchemaFromTable(reservation.table);
const sockets: WebSocket[] = [];
let chain: ReturnType<typeof env.SERVICE_ACTOR_VERSION_CHAIN.getByName>;

let repo: ReturnType<typeof env.SERVICE_ACTOR_VERSION_REPO.getByName>;
const archiveFor = (firstServiceIndex: number) =>
  env.SERVICE_ACTOR_VERSION_ARCHIVE.getByName(
    Effect.runSync(
      serviceActorVersionArchiveNameUtils.makeName({
        ...key,
        firstServiceIndex,
      }),
    ),
  );
const projection = () =>
  runInDurableObject(repo, ({ db, schema }) => ({
    head: db.select().from(schema.materializationHead).get()?.serviceIndex,
    pending: db.select().from(schema.exposedCommandOutbox).all().length,
    resources: db
      .select({ expiresAt: resources.expiresAt })
      .from(resources)
      .all()
      .map(row => row.expiresAt),
  }));
const backlog = () =>
  runInDurableObject(chain, ({ db, schema }) => ({
    head: db.select().from(schema.historyHead).get()?.serviceIndex,
    cursor: db.select().from(schema.archiveFanoutSubscribers).get()
      ?.acknowledgedServiceIndex,
    publicCount: db.select().from(schema.exposedCommands).all().length,
    privateCount: db.select().from(schema.commandResolutions).all().length,
  }));
function observeSocket(socket: WebSocket | null) {
  if (!socket) throw new Error('Missing Actor socket');
  const frames: IServiceSocketServerMessage[] = [];
  let closeCode: number | undefined;
  socket.addEventListener('message', event => {
    frames.push(JSON.parse(String(event.data)));
  });
  socket.addEventListener('close', event => {
    closeCode = event.code;
  });
  socket.accept();
  sockets.push(socket);
  return { socket, frames, closeCode: () => closeCode };
}
const owner = {
  actorName: key.actorName,
  actorVersion: 1,
  sessionName: 'viewer',
  nodeId: 'node_prefix',
  claims,
};
const request = {
  serviceSessionLock: lock,
  claims,
  sessionName: owner.sessionName,
  nodeId: owner.nodeId,
};
const emptyDelta = { upserted: [], deleted: [] };
beforeEach(async () => {
  await reset();
  chain = env.SERVICE_ACTOR_VERSION_CHAIN.getByName(
    Effect.runSync(serviceActorVersionChainNameUtils.makeName(key)),
  );
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  repo = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(
      serviceActorVersionRepoNameUtils.makeName({
        ...key,
        identity: claims.identity,
      }),
    ),
  );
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
  for (const socket of sockets) socket.close();
  sockets.length = 0;
  vi.restoreAllMocks();
  await reset();
});

it('retains the imported first checkpoint across suffix publication, eviction and a repeated initialization', async () => {
  const importedKey = { ...key, projection: { userId: 'rsv_imported' } };
  const history = env.SERVICE_ACTOR_VERSION_CHAIN.getByName(
    Effect.runSync(serviceActorVersionChainNameUtils.makeName(importedKey)),
  );
  const checkpoint = {
    caughtUpThrough: 246,
    dispositionChainHash: 'a'.repeat(64),
  };
  expect((await history.initializeCheckpoint(checkpoint)).result._tag).toBe(
    'Success',
  );
  expect(
    await history.getBrowserCommands({ afterServiceIndex: 245, models: {} }),
  ).toMatchObject({
    result: {
      _tag: 'Failure',
      failure: { code: 'session-replay-cursor-invalid' },
    },
  });
  for (const serviceIndex of [245, 246.5, 247]) {
    expect(
      (await history.getCheckpoint({ serviceIndex })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-projection-checkpoint-invalid' },
    });
  }
  expect(
    (
      await history.appendExposedCommands({
        sourceKey: importedKey,
        commands: [
          {
            serviceIndex: 247,
            id: 'cmd_imported247',
            commandName: 'probeCapability',
            dispositionChainHash: 'b'.repeat(64),
            delta: emptyDelta,
            commandResolution: null,
          },
        ],
      })
    ).result._tag,
  ).toBe('Success');
  await runInDurableObject(history, instance =>
    Effect.runPromise(instance.archiveFanout.drain()),
  );
  await evictDurableObject(history);
  expect((await history.initializeCheckpoint(checkpoint)).result._tag).toBe(
    'Success',
  );
  expect((await history.getCheckpoint({ serviceIndex: 246 })).result).toEqual({
    _tag: 'Success',
    success: {
      serviceIndex: 246,
      dispositionChainHash: checkpoint.dispositionChainHash,
    },
  });
  expect((await history.getCheckpoint({ serviceIndex: 247 })).result).toEqual({
    _tag: 'Success',
    success: { serviceIndex: 247, dispositionChainHash: 'b'.repeat(64) },
  });
  const conflict = {
    _tag: 'Failure',
    failure: { code: 'actor-initial-checkpoint-conflict' },
  };
  for (const change of [
    { caughtUpThrough: 247 },
    { dispositionChainHash: 'c'.repeat(64) },
  ]) {
    expect(
      (await history.initializeCheckpoint({ ...checkpoint, ...change })).result,
    ).toMatchObject(conflict);
  }
  await runInDurableObject(history, ({ db, schema }) =>
    db.delete(schema.initialCheckpoint).run(),
  );
  expect((await history.initializeCheckpoint(checkpoint)).result).toMatchObject(
    conflict,
  );
});

const reservations = () =>
  env.SERVICE_CHAIN.getByName(
    Effect.runSync(serviceChainNameUtils.makeName(key)),
  );
const createReservation = {
  commandName: 'createReservation',
  contractVersion: 1,
  serviceName: key.serviceName,
  serviceVersion: 1,
  kind: 'actor' as const,
  actorName: key.actorName,
  actorVersion: 1,
  claims,
  nodeId: 'node_prefix',
  sessionName: 'viewer',
  sessionId: 'sesn_prefix' as const,
  sessionIndex: 1,
  pushIndex: 1,
};
it('rejects the whole Node batch when its second payload is invalid', async () => {
  const service = reservations();
  const command = {
    ...createReservation,
    payload: '{"reservationId":"rsv_selected","expiresAt":60000}',
  };
  const invalid = {
    ...command,
    sessionIndex: 2,
    pushIndex: 2,
    payload: '{"reservationId":"rsv_selected","expiresAt":"tomorrow"}',
  };
  expect(
    (await service.admitFromServiceNode({ commands: [command, invalid] }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'decode-command-payload-failed' },
  });
  expect((await service.getServiceCommand({ serviceIndex: 1 })).result).toEqual(
    {
      _tag: 'Success',
      success: null,
    },
  );
  const retry = (await service.admitFromServiceNode({ commands: [command] }))
    .result;
  if (retry._tag === 'Failure') expect.fail(JSON.stringify(retry.failure));
  const [admitted] = retry.success;
  if (admitted?._tag !== 'Admitted') {
    expect.fail('The rejected batch consumed push 1');
  }
  expect(
    (await service.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: admitted.id, pushIndex: 1 },
  });
  expect((await service.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect.poll(projection).toMatchObject({ head: 1 });
});

function interceptHistory() {
  const lookup = env.SERVICE_ACTOR_CHAIN.getByName.bind(
    env.SERVICE_ACTOR_CHAIN,
  );
  const checkpoints: number[] = [];
  const resolutions: number[] = [];
  const controls: {
    checkpoints: number[];
    resolutions: number[];
    blocked: boolean;
    conflict: boolean;
    hold?: () => Promise<void>;
  } = {
    checkpoints,
    resolutions,
    blocked: false,
    conflict: false,
  };
  vi.spyOn(env.SERVICE_ACTOR_CHAIN, 'getByName').mockImplementation(
    name =>
      new Proxy(lookup(name), {
        get(stub, method) {
          if (method === 'appendExposedCommands' && controls.blocked) {
            return (
              props: Parameters<ServiceActorChain['appendExposedCommands']>[0],
            ) =>
              stub.appendExposedCommands({
                ...props,
                sourceKey: { ...props.sourceKey, actorName: 'other' },
              });
          }
          if (method === 'getCheckpoint') {
            return async (
              props: Parameters<ServiceActorChain['getCheckpoint']>[0],
            ) => {
              checkpoints.push(props.index);
              await controls.hold?.();
              const history: Pick<ServiceActorChain, 'getCheckpoint'> = stub;
              const reply = await history.getCheckpoint(props);
              if (controls.conflict && reply.result._tag === 'Success') {
                return {
                  ...reply,
                  result: {
                    ...reply.result,
                    success: {
                      ...reply.result.success,
                      dispositionChainHash: 'f'.repeat(64),
                    },
                  },
                };
              }
              return reply;
            };
          }
          if (method === 'getResolvedThrough') {
            return (
              props: Parameters<ServiceActorChain['getResolvedThrough']>[0],
            ) => {
              resolutions.push(props.throughIndex);
              return stub.getResolvedThrough(props);
            };
          }
          return Reflect.get(stub, method);
        },
      }),
  );
  return controls;
}

it('publishes and proves snapshot N even when N+1 commits during its checkpoint read', async () => {
  const service = reservations();
  const command = {
    ...createReservation,
    payload: '{"reservationId":"rsv_selected","expiresAt":60000}',
  };
  const history = interceptHistory();
  history.blocked = true;
  expect(
    (await service.admitFromServiceNode({ commands: [command] })).result._tag,
  ).toBe('Success');
  expect((await service.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect.poll(projection).toMatchObject({ head: 1 });
  expect(await repo.getSnapshot(request)).toMatchObject({
    result: {
      _tag: 'Failure',
      failure: { code: 'projection-history-publication-failed' },
    },
  });
  expect(history.checkpoints).toEqual([]);
  history.blocked = false;
  await evictDurableObject(repo);
  await repo.awaitStartup();
  let reached = false;
  let releaseCheckpoint: () => void;
  history.hold = () =>
    new Promise<void>(resolve => {
      delete history.hold;
      releaseCheckpoint = resolve;
      reached = true;
    });
  const captured = repo.getSnapshot(request);
  await expect.poll(() => reached).toBe(true);
  try {
    const next = {
      ...command,
      sessionIndex: 2,
      pushIndex: 2,
      payload: JSON.stringify({
        reservationId: 'rsv_hidden',
        expiresAt: 60_001,
      }),
    };
    expect(
      (await service.admitFromServiceNode({ commands: [next] })).result._tag,
    ).toBe('Success');
    expect((await service.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    // The hidden create resolves its push without writing the row or running the extension.
    expect(
      (await service.getServiceCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        outcome: {
          result: {
            _tag: 'Failure',
            failure: { code: 'operation-row-not-found' },
          },
        },
      },
    });
    await expect.poll(projection).toMatchObject({ head: 2 });
    expect(await repo.getSnapshot(request)).toMatchObject({
      result: {
        _tag: 'Success',
        success: { serviceIndex: 2, resolvedThrough: 2 },
      },
    });
  } finally {
    await runInDurableObject(repo, () => releaseCheckpoint());
  }
  expect(await captured).toMatchObject({
    result: {
      _tag: 'Success',
      success: {
        serviceIndex: 1,
        resolvedThrough: 1,
        resources: [{ id: 'rsv_selected', expiresAt: 60_001 }],
      },
    },
  });
  expect(history.checkpoints).toEqual([1, 2]);
  expect(history.resolutions).toEqual([2, 1]);
  expect(
    await runInDurableObject(repo, ({ db, schema }) => ({
      resources: db.select().from(resources).orderBy(resources.id).all(),
      head: db.select().from(schema.materializationHead).all(),
      outbox: db.select().from(schema.exposedCommandOutbox).all(),
    })),
  ).toMatchObject({
    resources: [{ id: 'rsv_selected' }],
    head: [{ serviceIndex: 2 }],
    outbox: [],
  });
  history.conflict = true;
  expect(await repo.getSnapshot(request)).toMatchObject({
    result: {
      _tag: 'Failure',
      failure: { code: 'projection-history-checkpoint-conflict' },
    },
  });
  expect(history.resolutions).toEqual([2, 1]);
});

const mismatch = 'projection-state-identity-mismatch';
const invalidClaims = 'service-session-claims-invalid';
const staleContract = { commandName: 'probeCapability', version: 2 };
it.each([
  [
    'Actor name',
    { serviceSessionLock: { ...lock, actorName: 'other' } },
    mismatch,
  ],
  [
    'Actor version',
    { serviceSessionLock: { ...lock, actorVersion: 2 } },
    mismatch,
  ],
  ['session name', { sessionName: 'other' }, mismatch],
  ['user', { claims: { ...claims, identity: { userId: 'other' } } }, mismatch],
  [
    'extra claim',
    { claims: { ...claims, claims: { ...claims.claims, extra: true } } },
    invalidClaims,
  ],
  ['missing role', { claims: { ...claims, claims: {} } }, invalidClaims],
  [
    'extra lock field',
    { serviceSessionLock: { ...lock, extra: true } },
    'service-session-lock-encode-failed',
  ],
  [
    'stale contract',
    {
      serviceSessionLock: {
        ...lock,
        contracts: { probeCapability: staleContract },
      },
    },
    'service-session-lock-unsupported',
  ],
] as const)(
  'withholds the snapshot for a mismatched %s before proving its history',
  async (_, change, code) => {
    const history = interceptHistory();
    const { result } = await repo.getSnapshot({ ...request, ...change });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(history.checkpoints).toEqual([]);
  },
);

const first: IServiceExposedPublication = {
  id: 'cmd_prefix_1',
  serviceIndex: 1,
  commandName: 'probeCapability',
  dispositionChainHash: '1'.repeat(64),
  delta: emptyDelta,
  commandResolution: {
    nodeId: owner.nodeId,
    sessionName: owner.sessionName,
    claims: { identity: claims.identity },
    pushIndex: 1,
    failure: null,
  },
};
it.each([
  { systemId: 'sys_other' },
  { serviceName: 'other' },
  { serviceVersion: 2 },
  { actorName: 'other' },
  { actorVersion: 2 },
  { projection: { userId: 'other' } },
])(
  'rejects publication from %j at the Chain and Archive before writing',
  async change => {
    const archive = archiveFor(1);
    const input = { sourceKey: { ...key, ...change }, commands: [first] };
    const denied = {
      _tag: 'Failure',
      failure: { code: 'projection-history-source-mismatch' },
    };
    const before = await backlog();
    expect((await chain.appendExposedCommands(input)).result).toMatchObject(
      denied,
    );
    expect(await backlog()).toEqual(before);
    expect((await archive.appendExposedCommands(input)).result).toMatchObject(
      denied,
    );
    expect(await archive.getExposedCommand({ serviceIndex: 1 })).toMatchObject({
      result: { _tag: 'Success', success: null },
    });
  },
);

const invalidCursor = {
  _tag: 'Failure',
  failure: { code: 'node-recovery-checkpoint-invalid' },
};
it.each([
  { afterOutcomeIndex: -1 },
  { afterOutcomeIndex: 0.5 },
  { throughServiceIndex: -1 },
  { throughServiceIndex: 0.5 },
  { afterOutcomeIndex: 1 },
  { owner: { ...owner, nodeId: null }, afterOutcomeIndex: 1 },
])('refuses an impossible recovery cursor %j', async change => {
  const { result } = await chain.getResolvedThrough({
    owner,
    afterOutcomeIndex: 0,
    throughServiceIndex: 0,
    ...change,
  });
  expect(result).toMatchObject(invalidCursor);
});

it('proves the full private prefix with structural identity independently of public payload decoding', async () => {
  const claims = {
    identity: { userId: 'rsv_selected', department: 'sales' },
  };
  const reader = { ...owner, claims };
  const failure = {
    _tag: 'ZerospinError',
    code: 'reservation-refused',
    scope: 'contract',
    message: 'Reservation refused',
    status: null,
    extra: {},
  } as const;
  const publications: IServiceExposedPublication[] = [1, 2, 3].map(
    serviceIndex => ({
      serviceIndex,
      id: `cmd_prefix_${serviceIndex}`,
      commandName: 'probeCapability',
      dispositionChainHash: String(serviceIndex).repeat(64),
      delta: emptyDelta,
      commandResolution: {
        sessionName: reader.sessionName,
        claims: reader.claims,
        pushIndex: serviceIndex === 3 ? 2 : 1,
        nodeId: serviceIndex === 2 ? 'node_other' : reader.nodeId,
        failure: serviceIndex !== 3 ? failure : null,
      },
    }),
  );
  expect(
    (
      await chain.appendExposedCommands({
        sourceKey: key,
        commands: publications,
      })
    ).result._tag,
  ).toBe('Success');
  await runInDurableObject(chain, instance =>
    Effect.runPromise(instance.archiveFanout.drain()),
  );
  const archive = archiveFor(1);
  const request = {
    owner: reader,
    afterOutcomeIndex: 2,
    throughServiceIndex: 3,
  };
  const resolved = { _tag: 'Success', success: 2 };
  expect((await chain.getResolvedThrough(request)).result).toEqual(resolved);
  expect(
    (
      await chain.getResolvedThrough({
        ...request,
        afterOutcomeIndex: 0,
        throughServiceIndex: 2,
      })
    ).result,
  ).toEqual({ _tag: 'Success', success: 1 });
  const reordered = {
    identity: { department: 'sales', userId: 'rsv_selected' },
  };
  expect(
    (
      await chain.getResolvedThrough({
        ...request,
        owner: { ...reader, claims: reordered },
      })
    ).result,
  ).toEqual(resolved);
  const summary = { owner: reader, throughServiceIndex: 3 };
  expect((await archive.getResolutionSummary(summary)).result).toEqual({
    _tag: 'Success',
    success: {
      count: 2,
      distinctCount: 2,
      minPushIndex: 1,
      maxPushIndex: 2,
      mismatches: 0,
    },
  });
  const retainedArchive: Pick<ServiceActorVersionArchive, 'getPage'> = archive;
  const page = {
    afterIndex: 0,
    maxIndex: 3,
    nodeId: reader.nodeId,
    afterPushIndex: 0,
  };
  expect((await retainedArchive.getPage(page)).result).toMatchObject({
    _tag: 'Success',
    success: {
      rows: [
        { id: 'cmd_prefix_1', commandResolution: { failure } },
        { id: 'cmd_prefix_3', commandResolution: { failure: null } },
      ],
    },
  });
  const history: Pick<ServiceActorVersionChain, 'getBrowserCommands'> = chain;
  const { result } = await history.getBrowserCommands({
    afterServiceIndex: 0,
    models: {},
  });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
  expect(
    result.success.commands.map(({ id, failure }) => ({ id, failure })),
  ).toEqual(publications.map(({ id }) => ({ id, failure: null })));
  for (const command of result.success.commands) {
    expect(command).not.toHaveProperty('pushIndex');
  }
  const denied = {
    _tag: 'Failure',
    failure: { code: 'node-recovery-caller-mismatch' },
  };
  for (const change of [{ actorName: 'other' }, { actorVersion: 2 }]) {
    const owner = { ...reader, ...change };
    expect(
      (await chain.getResolvedThrough({ ...request, owner })).result,
    ).toMatchObject(denied);
    expect(
      (await archive.getResolutionSummary({ ...summary, owner })).result,
    ).toMatchObject(denied);
  }
  for (const change of [
    { claims: { identity: { ...claims.identity, department: 'support' } } },
    { sessionName: 'anotherSession' },
  ]) {
    expect(
      (
        await chain.getResolvedThrough({
          ...request,
          owner: { ...reader, ...change },
        })
      ).result,
    ).toMatchObject(denied);
  }
  for (const cursor of [
    { nodeId: reader.nodeId },
    { afterPushIndex: 0 },
    { maxIndex: 0, afterIndex: 1 },
  ]) {
    expect(
      (await retainedArchive.getPage({ afterIndex: 0, ...cursor })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'session-replay-cursor-invalid' },
    });
  }

  expect(
    (await retainedArchive.getPage({ afterIndex: 0, maxIndex: 3 })).result,
  ).toEqual({
    _tag: 'Success',
    success: { rows: publications, lastIndex: 3 },
  });
  await runInDurableObject(archive, ({ db, schema }) => {
    db.update(schema.commandResolutions)
      .set({ claims: JSON.stringify({ ...claims, elevated: true }) })
      .where(eq(schema.commandResolutions.serviceIndex, 1))
      .run();
  });
  expect((await chain.getResolvedThrough(request)).result).toMatchObject(
    denied,
  );
  await runInDurableObject(archive, ({ db, schema }) => {
    db.update(schema.commandResolutions)
      .set({ claims: JSON.stringify(claims) })
      .where(eq(schema.commandResolutions.serviceIndex, 1))
      .run();
    db.update(schema.exposedCommands)
      .set({ delta: '{"upserted":false,"deleted":[]}' })
      .where(eq(schema.exposedCommands.serviceIndex, 1))
      .run();
  });
  expect((await chain.getResolvedThrough(request)).result).toEqual(resolved);
  expect((await retainedArchive.getPage(page)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-actor-version-archive-read-failed' },
  });
  const gap = {
    ...publications[2]!,
    serviceIndex: 4,
    id: 'cmd_prefix_gap' as const,
    dispositionChainHash: '4'.repeat(64),
    commandResolution: { ...publications[2]!.commandResolution!, pushIndex: 4 },
  };
  expect(
    (await chain.appendExposedCommands({ sourceKey: key, commands: [gap] }))
      .result._tag,
  ).toBe('Success');
  expect(
    (await chain.getResolvedThrough({ ...request, throughServiceIndex: 4 }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-outcome-gap' },
  });
});

// 1. Race a publication. 2. Replay the private backlog. 3. Refuse an impossible offset.
it('replays a final tail and private backlog, and rejects an impossible private offset before sending payloads', async () => {
  const failure = {
    _tag: 'ZerospinError',
    code: 'private-command-denied',
    message: 'Private failure',
    status: null,
    extra: null,
  } as const;
  const publications: IServiceExposedPublication[] = Array.from(
    { length: 66 },
    (_, offset) => ({
      serviceIndex: offset + 1,
      id: `cmd_replay_${offset + 1}`,
      commandName: 'probeCapability',
      dispositionChainHash: (offset + 1).toString(16).padStart(64, '0'),
      delta: emptyDelta,
      commandResolution:
        offset === 0 || offset === 1 || offset === 64
          ? {
              nodeId: offset === 1 ? 'node_foreign' : 'node_prefix',
              sessionName: 'viewer',
              claims: { identity: claims.identity },
              pushIndex: offset === 64 ? 2 : 1,
              failure: offset === 64 ? null : failure,
            }
          : null,
    }),
  );
  const initial = { sourceKey: key, commands: publications.slice(0, 64) };
  expect((await chain.appendExposedCommands(initial)).result._tag).toBe(
    'Success',
  );
  await runInDurableObject(chain, instance =>
    Effect.runPromise(instance.archiveFanout.drain()),
  );
  async function readySocket(id: string) {
    const response = await chain.fetch(`https://actor/socket?_pk=${id}`, {
      headers,
    });
    const state = observeSocket(response.webSocket);
    await vi.waitUntil(() => state.frames.at(-1)?.type === 'ready');
    state.frames.length = 0;
    return state;
  }
  const resume = {
    type: 'resume',
    nodeId: 'node_prefix',
    serviceIndex: 0,
    outcomeIndex: 0,
    dispositionChainHash: genesisDispositionChainHash(),
  };
  // 1. Publish one more command during the first replay frame.
  const full = await readySocket('replay_0');
  await runInDurableObject(chain, instance => {
    const connection =
      instance.getConnection<IServiceConnectionState>('replay_0');
    if (connection === undefined) {
      expect.fail('Expected a retained connection');
    }
    const send = connection.send;
    vi.spyOn(connection, 'send').mockImplementationOnce(message => {
      send.call(connection, message);
      Effect.runSync(
        appendExposedCommands(instance.db, {
          key,
          sourceKey: key,
          commands: publications.slice(64, 65),
        }),
      );
    });
  });

  full.socket.send(JSON.stringify(resume));
  await expect.poll(() => full.frames.at(-1)?.type).toBe('replay-complete');

  // 2. A current public cursor can still have private outcomes to receive.
  const privateOnly = await readySocket('replay_1');
  privateOnly.socket.send(
    JSON.stringify({
      ...resume,
      serviceIndex: 65,
      dispositionChainHash: publications[64]!.dispositionChainHash,
    }),
  );
  await expect
    .poll(() => privateOnly.frames.at(-1)?.type)
    .toBe('replay-complete');
  const complete = {
    type: 'replay-complete',
    serviceIndex: 65,
    dispositionChainHash: publications[64]?.dispositionChainHash,
    outcomeIndex: 2,
  };
  expect(
    full.frames.map(frame =>
      frame.type === 'commands'
        ? frame.commands.map(command => command.serviceIndex)
        : frame,
    ),
  ).toEqual([Array.from({ length: 64 }, (_, i) => i + 1), [65], complete]);
  for (const { frames } of [full, privateOnly]) {
    const commands = frames.flatMap(frame =>
      frame.type === 'commands' ? frame.commands : [],
    );
    expect(
      commands
        .filter(row => 'pushIndex' in row)
        .map(row => [row.serviceIndex, row.pushIndex, row.failure]),
    ).toEqual([
      [1, 1, failure],
      [65, 2, null],
    ]);
    for (const command of commands.filter(row => !('pushIndex' in row))) {
      expect(command.failure).toBeNull();
    }
  }
  expect(
    privateOnly.frames.flatMap(frame =>
      frame.type === 'commands' ? frame.commands : [],
    ),
  ).toHaveLength(2);
  expect(privateOnly.frames.at(-1)).toEqual(complete);
  // 3. Reject the third socket before sending either stream.
  const invalid = await readySocket('replay_2');
  invalid.socket.send(JSON.stringify({ ...resume, outcomeIndex: 3 }));
  await expect.poll(invalid.closeCode).toBe(4003);
  expect(invalid.frames).toEqual([
    { type: 'state-required', reason: 'server-failure' },
  ]);
  expect(
    await runInDurableObject(chain, instance => ({
      locks: instance.db.select().from(instance.schema.connectionLocks).all(),
      phases: Array.from(
        instance.getConnections<IServiceConnectionState>(),
        connection => connection.state?.phase,
      ),
    })),
  ).toMatchObject({
    locks: [{ connectionId: 'replay_0' }, { connectionId: 'replay_1' }],
    phases: ['live', 'live'],
  });
  const next = { sourceKey: key, commands: publications.slice(65) };
  expect((await chain.appendExposedCommands(next)).result._tag).toBe('Success');
  for (const state of [full, privateOnly]) {
    await expect
      .poll(() => state.frames.at(-1))
      .toMatchObject({ type: 'commands', commands: [{ serviceIndex: 66 }] });
  }
});

it('archives complete private publications through lost replies and rollover while bounding only unarchived backlog', async () => {
  const archiveOwner = { ...owner, nodeId: 'node_archive' };
  const publications: IServiceExposedPublication[] = Array.from(
    { length: 66 },
    (_, offset) => ({
      serviceIndex: offset + 1,
      id: `cmd_archive_${offset + 1}`,
      commandName: 'probeCapability',
      dispositionChainHash: (offset + 1).toString(16).padStart(64, '0'),
      delta: emptyDelta,
      commandResolution:
        offset === 0 || offset >= 64
          ? {
              nodeId: archiveOwner.nodeId,
              sessionName: archiveOwner.sessionName,
              claims: { identity: archiveOwner.claims.identity },
              pushIndex: offset === 0 ? 1 : offset - 62,
              failure: null,
            }
          : null,
    }),
  );
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
  let archiveAttempts = 0;
  let archiveFault: 'offline' | 'lost reply' | null = 'offline';
  let lostReplies = 0;
  const appendArchive =
    ServiceActorVersionArchive.prototype.appendExposedCommands;
  vi.spyOn(
    ServiceActorVersionArchive.prototype,
    'appendExposedCommands',
  ).mockImplementation(
    async function (this: ServiceActorVersionArchive, props) {
      archiveAttempts++;
      if (archiveFault === 'offline') throw new Error('Archive unavailable');
      const reply = await appendArchive.call(this, props);
      if (archiveFault === 'lost reply' && reply.result._tag === 'Success') {
        lostReplies += 1;
        throw new Error(
          'Lost Archive reply after durable public/private commit',
        );
      }
      return reply;
    },
  );
  const firstPage = { sourceKey: key, commands: publications.slice(0, 64) };
  const tail = { sourceKey: key, commands: publications.slice(64) };
  const retry = { sourceKey: key, commands: publications.slice(0, 1) };
  expect((await chain.appendExposedCommands(firstPage)).result._tag).toBe(
    'Success',
  );
  expect((await chain.appendExposedCommands(tail)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-actor-archive-backlog-full' },
  });
  expect((await chain.appendExposedCommands(retry)).result._tag).toBe(
    'Success',
  );
  await evictDurableObject(chain);
  expect(
    (await chain.getCheckpoint({ serviceIndex: 64 })).result,
  ).toMatchObject({ success: { serviceIndex: 64 } });
  expect(archiveAttempts).toBe(0);
  archiveFault = 'lost reply';
  expect(await runDurableObjectAlarm(chain)).toBe(true);
  await expect.poll(() => lostReplies).toBe(1);
  expect(await backlog()).toEqual({
    head: 64,
    cursor: 0,
    publicCount: 64,
    privateCount: 1,
  });
  archiveFault = null;
  await evictDurableObject(chain);
  expect(await runDurableObjectAlarm(chain)).toBe(true);
  await expect
    .poll(backlog)
    .toEqual({ head: 64, cursor: 64, publicCount: 0, privateCount: 0 });
  const firstArchive = archiveFor(1);
  expect(
    await firstArchive.getExposedCommand({ serviceIndex: 1 }),
  ).toMatchObject({ result: { _tag: 'Success', success: publications[0] } });
  await runInDurableObject(firstArchive, instance => {
    vi.spyOn(instance.db, 'transaction').mockImplementationOnce(() => {
      throw new Error('Failed query: insert into exposedCommands', {
        cause: new Error('database or disk is full: SQLITE_FULL'),
      });
    });
  });
  expect((await chain.appendExposedCommands(tail)).result._tag).toBe('Success');
  expect(await runDurableObjectAlarm(chain)).toBe(true);
  await expect
    .poll(backlog)
    .toEqual({ head: 66, cursor: 66, publicCount: 0, privateCount: 0 });
  expect(
    await runInDurableObject(chain, ({ db, schema }) =>
      db.select().from(schema.archives).all(),
    ),
  ).toEqual([{ firstServiceIndex: 1 }, { firstServiceIndex: 65 }]);
  for (const [afterOutcomeIndex, throughServiceIndex, success] of [
    [0, 64, 1],
    [3, 66, 3],
  ] as const) {
    expect(
      (
        await chain.getResolvedThrough({
          owner: archiveOwner,
          afterOutcomeIndex,
          throughServiceIndex,
        })
      ).result,
    ).toEqual({ _tag: 'Success', success });
  }
  const changed = {
    ...archiveOwner,
    claims: { ...claims, claims: { role: 'changed' } },
  };
  expect(
    (
      await chain.getResolvedThrough({
        owner: changed,
        afterOutcomeIndex: 0,
        throughServiceIndex: 66,
      })
    ).result,
  ).toEqual({ _tag: 'Success', success: 3 });
  expect((await chain.getCheckpoint({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: {
      serviceIndex: 1,
      dispositionChainHash: publications[0]!.dispositionChainHash,
    },
  });
  expect(
    await chain.getBrowserCommands({ afterServiceIndex: 64, models: {} }),
  ).toMatchObject({
    result: {
      _tag: 'Success',
      success: {
        serviceIndex: 66,
        commands: [{ serviceIndex: 65 }, { serviceIndex: 66 }],
      },
    },
  });
  expect((await chain.appendExposedCommands(retry)).result._tag).toBe(
    'Success',
  );
  const missingPrivate = { ...publications[0]!, commandResolution: null };
  const altered = { sourceKey: key, commands: [missingPrivate] };
  expect((await chain.appendExposedCommands(altered)).result._tag).toBe(
    'Success',
  );
  expect(
    (await firstArchive.appendExposedCommands(altered)).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'exposed-command-conflict' },
  });
  const readArchive = vi
    .spyOn(ServiceActorVersionArchive.prototype, 'getExposedCommand')
    .mockRejectedValue(new Error('Old Archive unavailable'));
  expect(
    await chain.appendExposedCommands({
      sourceKey: key,
      commands: [
        missingPrivate,
        {
          ...publications[65]!,
          serviceIndex: 67,
          id: 'cmd_archive_67',
          commandResolution: null,
        },
      ],
    }),
  ).toMatchObject({ result: { _tag: 'Success' } });
  expect(readArchive).not.toHaveBeenCalled();
  expect(
    (
      await chain.appendExposedCommands({
        ...retry,
        sourceKey: { ...key, projection: { userId: 'another' } },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'projection-history-source-mismatch' },
  });
  expect(
    (
      await chain.appendExposedCommands({
        sourceKey: key,
        commands: [{ ...publications[0]!, dispositionChainHash: 'invalid' }],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'exposed-command-invalid' },
  });
  readArchive.mockRestore();
  expect(
    await firstArchive.getExposedCommand({ serviceIndex: 1 }),
  ).toMatchObject({ result: { _tag: 'Success', success: publications[0] } });
});

// 1. Reject an oversized page. 2. Fill the outbox. 3. Recover before applying the suffix.
it('bounds pending Actor publications before resource changes and drains them before cold catch-up', async () => {
  const source = env.SERVICE_VERSION_CHAIN.getByName(
    Effect.runSync(serviceVersionChainNameUtils.makeName(key)),
  );
  let previousDispositionChainHash = genesisDispositionChainHash();
  const commands = Array.from({ length: 66 }, (_, offset) => {
    const serviceIndex = offset + 1;
    const id = `cmd_pending_${String(serviceIndex).padStart(3, '0')}`;
    const outcome = {
      result: { _tag: 'Success' as const, success: null },
      finalizedAt: new Date(1_000 + serviceIndex),
    };
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash,
      serviceIndex,
      commandId: id,
      outcome,
    });
    previousDispositionChainHash = dispositionChainHash;
    return Schema.decodeUnknownSync(
      Schema.toType(EvaluatedServiceCommandSchema),
    )({
      serviceName: key.serviceName,
      serviceVersion: 1,
      serviceIndex,
      id,
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_selected',
        expiresAt: serviceIndex,
      }),
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      outcome,
      dispositionChainHash,
      operations: [
        {
          operationIndex: 0,
          operationName: offset === 0 ? 'create' : 'update',
          modelName: 'reservation',
          modelVersion: 1,
          resourceId: 'rsv_selected',
          body: JSON.stringify({ attributes: { expiresAt: serviceIndex } }),
        },
      ],
    });
  });
  const subscriber = await repo.actorVersionRepoFanoutSubscriber({
    systemId: key.systemId,
    serviceName: key.serviceName,
    serviceVersion: 1,
  });
  // 1. An oversized page cannot change the projection.
  expect(
    (await subscriber.receive({ rows: commands, lastIndex: 66 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-projection-publication-batch-too-large' },
  });
  expect(await projection()).toEqual({ head: 0, pending: 0, resources: [] });

  // 2. Block publication while the first 64 changes commit.
  const history = interceptHistory();
  history.blocked = true;
  expect(
    (await source.appendEvaluatedCommands({ commands: commands.slice(0, 64) }))
      .result._tag,
  ).toBe('Success');
  const full = { head: 64, pending: 64, resources: [64] };
  await expect.poll(projection).toEqual(full);
  expect(
    (await subscriber.receive({ rows: commands.slice(64), lastIndex: 66 }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-projection-publication-backlog-full' },
  });
  expect(await projection()).toEqual(full);
  expect(
    (await subscriber.receive({ rows: commands.slice(0, 64), lastIndex: 64 }))
      .result._tag,
  ).toBe('Success');
  expect(await projection()).toEqual(full);
  expect(
    (await source.appendEvaluatedCommands({ commands: commands.slice(64) }))
      .result._tag,
  ).toBe('Success');
  subscriber[Symbol.dispose]();

  // 3. Cold recovery drains committed publications before accepting the suffix.
  await evictDurableObject(repo);
  history.blocked = false;
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  await expect
    .poll(projection)
    .toEqual({ head: 66, pending: 0, resources: [66] });
});

it('keeps cold Actor history and archival recovery available after release removal while refusing sockets', async () => {
  const archive = vi
    .spyOn(ServiceActorVersionArchive.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('Archive temporarily unavailable'));
  expect(
    (await chain.appendExposedCommands({ sourceKey: key, commands: [first] }))
      .result._tag,
  ).toBe('Success');
  const response = await chain.fetch(
    'https://actor/socket?_pk=retired_hibernated',
    { headers },
  );
  const { socket, frames, closeCode } = observeSocket(response.webSocket);
  await expect.poll(() => frames.at(-1)?.type).toBe('ready');
  const retiredSystem = makeSystem({
    name: system.name,
    aggregates: {},
    services: {},
  });
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  const spec = makeSystemSpec({ system: retiredSystem });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  const original = requireAuthoredWorkerConfig();
  const hash = getAuthoredSystemSpecHash(original.system);
  configureAuthoredWorker(makeConfig({ system: retiredSystem }), spec.hash);
  archive.mockRestore();
  try {
    await evictDurableObject(chain);
    expect((await chain.getCheckpoint({ serviceIndex: 1 })).result).toEqual({
      _tag: 'Success',
      success: {
        serviceIndex: 1,
        dispositionChainHash: first.dispositionChainHash,
      },
    });
    await runDurableObjectAlarm(chain);
    await expect.poll(backlog).toMatchObject({ cursor: 1 });
    expect(
      await chain.getBrowserCommands({ afterServiceIndex: 0, models: {} }),
    ).toMatchObject({
      result: {
        _tag: 'Success',
        success: { commands: [{ id: first.id }] },
      },
    });
    expect(
      (
        await chain.getResolvedThrough({
          owner,
          afterOutcomeIndex: 0,
          throughServiceIndex: 1,
        })
      ).result,
    ).toEqual({ _tag: 'Success', success: 1 });
    socket.send(
      JSON.stringify({
        type: 'resume',
        nodeId: owner.nodeId,
        serviceIndex: 0,
        outcomeIndex: 0,
        dispositionChainHash: genesisDispositionChainHash(),
      }),
    );
    await expect.poll(closeCode).toBe(4003);
    expect(frames.filter(frame => frame.type === 'commands')).toEqual([]);
    const refused = observeSocket(
      (await chain.fetch('https://actor/socket?_pk=retired_new', { headers }))
        .webSocket,
    );
    await expect.poll(refused.closeCode).toBe(4004);
    expect(refused.frames.filter(frame => frame.type === 'commands')).toEqual(
      [],
    );
  } finally {
    configureAuthoredWorker(original, hash);
  }
});
