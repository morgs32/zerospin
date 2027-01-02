import { EvaluatedServiceCommandSchema } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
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
import { afterEach, beforeEach, expect, it } from 'vitest';

import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { serviceChainNameUtils } from '../../src/ServiceChain/serviceChainName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { serviceVersionChainNameUtils } from '../../src/ServiceVersionChain/serviceVersionChainName.ts';
import { serviceVersionRepoNameUtils } from '../../src/ServiceVersionRepo/serviceVersionRepoName.ts';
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
const claims = { identity: key.identity };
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

let repo: ReturnType<typeof env.SERVICE_ACTOR_VERSION_REPO.getByName>;
let socket: WebSocket | null = null;
const projection = () =>
  runInDurableObject(repo, ({ db, schema }) => ({
    head: db.select().from(schema.materializationHead).get()?.serviceIndex,
    resources: db
      .select({ expiresAt: resources.expiresAt })
      .from(resources)
      .all()
      .map(row => row.expiresAt),
  }));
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
const snapshotThrough = (initializedThrough: number) =>
  runInDurableObject(repo, instance =>
    instance.getSnapshot({ ...request, initializedThrough }),
  );
beforeEach(async () => {
  await reset();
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
  const ticket = (
    await systemRepo.createSessionWebSocketTicket({
      admission: {
        kind: 'serviceActor',
        projection: claims.identity,
        serviceName: key.serviceName,
        serviceVersion: key.serviceVersion,
        nodeId: owner.nodeId,
        claims,
        serviceSessionLock: lock,
      },
    })
  ).result;
  if (ticket._tag === 'Failure') expect.fail(JSON.stringify(ticket.failure));
  const response = await systemRepo.fetch(
    new Request(
      `https://system/ws-service-session-commands?ticket=${ticket.success}`,
      { headers: { Upgrade: 'websocket' } },
    ),
  );
  socket = response.webSocket;
  if (!socket)
    expect.fail(`Missing Service Session socket: ${response.status}`);
  socket.accept();
  await runDurableObjectAlarm(repo);
  await expect
    .poll(async () => (await repo.getInitializationStatus()).result)
    .toEqual({
      _tag: 'Success',
      success: { status: 'ready' },
    });
});
afterEach(async () => {
  socket?.close();
  socket = null;
  await reset();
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
it('recovers only the authenticated Node’s published original outcomes', async () => {
  const service = reservations();
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    Effect.runSync(serviceVersionChainNameUtils.makeName(key)),
  );
  const pushRequest = {
    systemId: key.systemId,
    nodeId: owner.nodeId,
    claims,
    serviceSessionLock: makeServiceSessionLock({
      identity: actor.authentication.identity,
      kind: 'service',
      serviceName: key.serviceName,
      serviceVersion: key.serviceVersion,
      actorName: key.actorName,
      actorVersion: key.actorVersion,
      sessionName: owner.sessionName,
      claimsSchema: actor.claimsSchema,
      contracts: {
        createReservation: actor.contracts.createReservation,
        renewSelectedReservation: actor.contracts.renewSelectedReservation,
      },
      models: { reservation },
      modelNames: ['reservation'],
    }),
    afterPushIndex: 0,
    through: 4,
  };
  const noOp = {
    ...createReservation,
    commandName: 'renewSelectedReservation',
    payload: '{}',
  };
  const first = {
    ...createReservation,
    sessionIndex: 2,
    pushIndex: 2,
    payload: '{"reservationId":"rsv_selected","expiresAt":60000}',
  };
  const other = {
    ...first,
    nodeId: 'node_other',
    sessionId: 'sesn_other' as const,
    sessionIndex: 1,
    pushIndex: 1,
    payload: '{"reservationId":"rsv_other","expiresAt":60000}',
  };
  const failed = {
    ...first,
    sessionIndex: 3,
    pushIndex: 3,
    payload: '{"reservationId":"rsv_hidden","expiresAt":60000}',
  };
  expect((await history.readPushResolutions(pushRequest)).result).toEqual({
    _tag: 'Success',
    success: { resolutions: [], through: 0, hasMore: false },
  });
  expect(
    (await service.admitFromServiceNode({ commands: [noOp] })).result._tag,
  ).toBe('Success');
  expect((await service.executeCommandsThrough(1)).result._tag).toBe('Success');
  const noOpEvaluation = () => history.getEvaluatedCommand({ serviceIndex: 1 });
  await expect.poll(noOpEvaluation).toMatchObject({
    result: {
      _tag: 'Success',
      success: {
        serviceIndex: 1,
        payload: noOp.payload,
        operations: [],
        outcome: { _tag: 'Success' },
      },
    },
  });
  const { result: evaluated } = await noOpEvaluation();
  if (evaluated._tag !== 'Success' || evaluated.success === null) {
    expect.fail('Missing published no-op evaluation');
  }
  await expect
    .poll(async () => (await snapshotThrough(1)).result)
    .toMatchObject({
      _tag: 'Success',
      success: {
        serviceIndex: 1,
        dispositionChainHash: evaluated.success.dispositionChainHash,
        resources: [],
      },
    });
  expect(
    (await service.admitFromServiceNode({ commands: [first, other, failed] }))
      .result._tag,
  ).toBe('Success');
  expect((await service.executeCommandsThrough(4)).result._tag).toBe('Success');

  const page = () => history.readPushResolutions(pushRequest);
  await expect.poll(page).toMatchObject({
    result: {
      _tag: 'Success',
      success: {
        through: 4,
        hasMore: false,
        resolutions: [
          {
            nodeId: owner.nodeId,
            pushIndex: 1,
            serviceIndex: 1,
            dispositionChainHash: evaluated.success.dispositionChainHash,
            payload: noOp.payload,
            outcome: { _tag: 'Success' },
          },
          {
            nodeId: owner.nodeId,
            pushIndex: 2,
            serviceIndex: 2,
            payload: first.payload,
            outcome: { _tag: 'Success' },
          },
          {
            nodeId: owner.nodeId,
            pushIndex: 3,
            serviceIndex: 4,
            payload: failed.payload,
            outcome: {
              _tag: 'Failure',
              failure: { code: 'operation-row-not-found' },
            },
          },
        ],
      },
    },
  });
  expect(
    (await history.readPushResolutions({ ...pushRequest, through: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { through: 1, hasMore: false, resolutions: [{ pushIndex: 1 }] },
  });
  expect(
    (await history.readPushResolutions({ ...pushRequest, afterPushIndex: 2 }))
      .result,
  ).toMatchObject({
    _tag: 'Success',
    success: { through: 4, hasMore: false, resolutions: [{ pushIndex: 3 }] },
  });
  const checkpoint = (await history.getEvaluatedCommand({ serviceIndex: 4 }))
    .result;
  if (checkpoint._tag !== 'Success' || !checkpoint.success) {
    expect.fail('Missing published Service checkpoint');
  }
  await expect
    .poll(async () => (await snapshotThrough(4)).result)
    .toMatchObject({
      _tag: 'Success',
      success: {
        serviceIndex: 4,
        dispositionChainHash: checkpoint.success.dispositionChainHash,
        resources: [{ id: 'rsv_selected', expiresAt: 60_001 }],
      },
    });
  expect(
    (
      await history.readPushResolutions({
        ...pushRequest,
        nodeId: other.nodeId,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { resolutions: [{ nodeId: other.nodeId, serviceIndex: 3 }] },
  });
  expect(
    (
      await history.readPushResolutions({
        ...pushRequest,
        claims: { ...claims, identity: { userId: 'rsv_other' } },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-admission-identity-mismatch' },
  });
});

it('refuses a snapshot below the requested Service index when history is unavailable', async () => {
  expect((await snapshotThrough(1)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'fanout-catchup-history-missing' },
  });
});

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
  const versionRepo = env.SERVICE_VERSION_REPO.getByName(
    Effect.runSync(serviceVersionRepoNameUtils.makeName(key)),
  );
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    Effect.runSync(serviceVersionChainNameUtils.makeName(key)),
  );
  expect((await versionRepo.readPage(null, 1)).result).toMatchObject({
    success: { checkpoint: { caughtUpThrough: 1 } },
  });
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({ success: { id: admitted.id } });
  expect((await snapshotThrough(1)).result).toMatchObject({
    _tag: 'Success',
    success: { serviceIndex: 1 },
  });
  expect(await projection()).toEqual({ head: 1, resources: [60_001] });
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
    { claims: { ...claims, claims: { extra: true } } },
    invalidClaims,
  ],
  ['obsolete claims', { claims: { ...claims, claims: {} } }, invalidClaims],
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
  'withholds the snapshot for a mismatched %s',
  async (_, change, code) => {
    const { result } = await repo.getSnapshot({ ...request, ...change });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
  },
);

it('rejects oversized publications and catches up from published history after eviction', async () => {
  const source = env.SERVICE_VERSION_CHAIN.getByName(
    Effect.runSync(serviceVersionChainNameUtils.makeName(key)),
  );
  // A ready projection can still be waiting to register its fanout cursor.
  await runDurableObjectAlarm(repo);
  await expect
    .poll(() =>
      runInDurableObject(source, ({ db, schema }) =>
        db.select().from(schema.actorVersionRepoFanoutSubscribers).all(),
      ),
    )
    .toMatchObject([
      {
        actorName: key.actorName,
        identityKey: JSON.stringify(key.identity),
        acknowledgedServiceIndex: 0,
      },
    ]);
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
  expect(
    (await source.appendEvaluatedCommands({ commands })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-evaluated-command-batch-too-large' },
  });
  expect(await projection()).toEqual({ head: 0, resources: [] });

  expect(
    (await source.appendEvaluatedCommands({ commands: commands.slice(0, 64) }))
      .result._tag,
  ).toBe('Success');
  await runDurableObjectAlarm(source);
  const prefix = { head: 64, resources: [64] };
  await expect.poll(projection).toEqual(prefix);
  expect(
    (await subscriber.receive({ rows: commands.slice(0, 64), lastIndex: 64 }))
      .result._tag,
  ).toBe('Success');
  expect(await projection()).toEqual(prefix);
  subscriber[Symbol.dispose]();

  await evictDurableObject(repo);
  expect(
    (await source.appendEvaluatedCommands({ commands: commands.slice(64) }))
      .result._tag,
  ).toBe('Success');
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  await expect.poll(projection).toEqual({ head: 66, resources: [66] });
});
