import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import type { IServiceSocketServerMessage } from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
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
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ServiceActorChain } from '../../src/ServiceActorChain/ServiceActorChain.ts';
import { serviceActorChainNameUtils } from '../../src/ServiceActorChain/serviceActorChainName.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { serviceChainNameUtils } from '../../src/ServiceChain/serviceChainName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import type { IServiceExposedPublication } from '../../src/serviceProjection/serviceProjectionDbConfig.ts';
import { EvaluatedServiceCommandSchema } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { serviceVersionChainNameUtils } from '../../src/ServiceVersionChain/serviceVersionChainName.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { system } from './system.ts';

const key = {
  systemId: getInstanceSystemId(),
  serviceName: 'reservations',
  serviceVersion: 1,
  actorName: 'capabilityViewer',
  actorVersion: 1,
  identity: { userId: 'rsv_selected' },
};
const claims = { identity: key.identity, claims: { role: 'reader' } };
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
  contracts: {
    renewSelectedReservation: actor.contracts.renewSelectedReservation,
  },
  models: { reservation },
  modelNames: ['reservation'],
});
const resources = makeDrizzleSchemaFromTable(reservation.table);
const sockets: WebSocket[] = [];
let chain: ReturnType<typeof env.SERVICE_ACTOR_CHAIN.getByName>;

let repo: ReturnType<typeof env.SERVICE_ACTOR_VERSION_REPO.getByName>;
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
  chain = env.SERVICE_ACTOR_CHAIN.getByName(
    Effect.runSync(serviceActorChainNameUtils.makeName(key)),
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
  const importedKey = { ...key, identity: { userId: 'rsv_imported' } };
  const history = env.SERVICE_ACTOR_CHAIN.getByName(
    Effect.runSync(serviceActorChainNameUtils.makeName(importedKey)),
  );
  const checkpoint = {
    caughtUpThrough: 246,
    dispositionChainHash: 'a'.repeat(64),
  };
  expect(
    (await history.initializeCheckpoint({ sourceKey: importedKey, checkpoint }))
      .result._tag,
  ).toBe('Success');
  expect(
    await history.readExposedCommands({
      sourceKey: importedKey,
      afterIndex: 245,
      throughIndex: 246,
      limit: 1,
    }),
  ).toMatchObject({
    result: {
      _tag: 'Failure',
      failure: { code: 'session-replay-cursor-invalid' },
    },
  });
  for (const serviceIndex of [245, 246.5, 247]) {
    expect(
      (
        await history.getCheckpoint({
          sourceKey: importedKey,
          index: serviceIndex,
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'projection-history-checkpoint-invalid' },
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
            commandName: 'renewSelectedReservation',
            dispositionChainHash: 'b'.repeat(64),
            delta: emptyDelta,
            commandResolution: null,
          },
        ],
      })
    ).result._tag,
  ).toBe('Success');
  await evictDurableObject(history);
  expect(
    (await history.initializeCheckpoint({ sourceKey: importedKey, checkpoint }))
      .result._tag,
  ).toBe('Success');
  expect(
    (await history.getCheckpoint({ sourceKey: importedKey, index: 246 }))
      .result,
  ).toEqual({
    _tag: 'Success',
    success: {
      ownerIndex: 246,
      dispositionChainHash: checkpoint.dispositionChainHash,
    },
  });
  expect(
    (await history.getCheckpoint({ sourceKey: importedKey, index: 247 }))
      .result,
  ).toEqual({
    _tag: 'Success',
    success: { ownerIndex: 247, dispositionChainHash: 'b'.repeat(64) },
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
      (
        await history.initializeCheckpoint({
          sourceKey: importedKey,
          checkpoint: { ...checkpoint, ...change },
        })
      ).result,
    ).toMatchObject(conflict);
  }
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
          _tag: 'Failure',
          failure: { code: 'operation-row-not-found' },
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
const staleContract = { commandName: 'renewSelectedReservation', version: 2 };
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
        contracts: { renewSelectedReservation: staleContract },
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

it.each([
  { throughIndex: -1 },
  { throughIndex: 0.5 },
  { nodeId: '' },
  { sessionName: '' },
])('refuses an invalid Node resolution request %j', async change => {
  const reply = await chain.getResolvedThrough({
    sourceKey: key,
    nodeId: owner.nodeId,
    sessionName: owner.sessionName,
    throughIndex: 0,
    ...change,
  });
  expect(reply.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-recovery-checkpoint-invalid' },
  });
});

it('replays archived pages and missing private results, and rejects an impossible private offset before sending payloads', async () => {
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
      id: `cmd_replay_${String(offset + 1).padStart(3, '0')}`,
      commandName: 'renewSelectedReservation',
      dispositionChainHash: (offset + 1).toString(16).padStart(64, '0'),
      delta: emptyDelta,
      commandResolution:
        offset === 0 || offset === 1 || offset === 64
          ? {
              nodeId: offset === 1 ? 'node_foreign' : 'node_prefix',
              sessionName: 'viewer',
              claims: { identity: claims.identity },
              pushIndex: offset === 64 ? 2 : 1,
              outcome:
                offset === 64
                  ? {
                      _tag: 'Success',
                      success: { renewed: true },
                      finalizedAt: new Date(65),
                    }
                  : { _tag: 'Failure', failure, finalizedAt: new Date(1) },
            }
          : null,
    }),
  );
  const initial = { sourceKey: key, commands: publications.slice(0, 64) };
  expect((await chain.appendExposedCommands(initial)).result._tag).toBe(
    'Success',
  );
  const suffix = { sourceKey: key, commands: publications.slice(64, 65) };
  expect((await chain.appendExposedCommands(suffix)).result._tag).toBe(
    'Success',
  );
  await evictDurableObject(chain);
  expect((await chain.appendExposedCommands(initial)).result._tag).toBe(
    'Success',
  );
  expect(
    (
      await chain.appendExposedCommands({
        sourceKey: key,
        commands: [{ ...publications[0]!, commandResolution: null }],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'exposed-command-conflict' },
  });
  async function readySocket() {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    const { result } = await systemRepo.createSessionWebSocketTicket({
      admission: {
        kind: 'serviceActor',
        projection: claims.identity,
        serviceName: key.serviceName,
        serviceVersion: 1,
        nodeId: owner.nodeId,
        claims,
        serviceSessionLock: lock,
      },
    });
    if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
    const response = await systemRepo.fetch(
      new Request(
        `https://system/ws-service-session-commands?ticket=${result.success}`,
        { headers: { Upgrade: 'websocket' } },
      ),
    );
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
  // 1. Replay the archived prefix and the current suffix.
  const full = await readySocket();
  full.socket.send(JSON.stringify(resume));
  await expect.poll(() => full.frames.at(-1)?.type).toBe('replay-complete');

  // 2. A current public cursor can still have private outcomes to receive.
  const privateOnly = await readySocket();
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
    expect(commands.filter(row => 'pushIndex' in row)).toMatchObject([
      {
        outcome: {
          _tag: 'Failure',
          failure,
          finalizedAt: new Date(1).toISOString(),
        },
      },
      {
        outcome: {
          _tag: 'Success',
          success: { renewed: true },
          finalizedAt: new Date(65).toISOString(),
        },
      },
    ]);
    for (const command of commands.filter(row => !('pushIndex' in row))) {
      expect(command).not.toHaveProperty('outcome');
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
  const invalid = await readySocket();
  invalid.socket.send(JSON.stringify({ ...resume, outcomeIndex: 3 }));
  await expect.poll(invalid.closeCode).toBe(4003);
  expect(invalid.frames).toEqual([
    { type: 'state-required', reason: 'connection-state-invalid' },
  ]);
  const next = { sourceKey: key, commands: publications.slice(65) };
  expect((await chain.appendExposedCommands(next)).result._tag).toBe('Success');
  for (const state of [full, privateOnly]) {
    await expect
      .poll(() => state.frames.at(-1))
      .toMatchObject({ type: 'commands', commands: [{ serviceIndex: 66 }] });
  }
});

it('bounds pending Actor publications before resource changes and drains them before cold catch-up', async () => {
  const source = env.SERVICE_VERSION_CHAIN.getByName(
    Effect.runSync(serviceVersionChainNameUtils.makeName(key)),
  );
  let previousDispositionChainHash = genesisDispositionChainHash();
  const commands = Array.from({ length: 66 }, (_, offset) => {
    const serviceIndex = offset + 1;
    const id = `cmd_pending_${String(serviceIndex).padStart(3, '0')}`;
    const outcome = {
      _tag: 'Success' as const,
      success: null,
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
      origin: 'direct',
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
