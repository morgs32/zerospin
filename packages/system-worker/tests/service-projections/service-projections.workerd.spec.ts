import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import {
  captureSelections,
  makeQueryDbVersion,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { encodeShape, primitives } from '@zerospin/shapes';
import * as shapeIds from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  listDurableObjectIds,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AggregateSessionApi } from '../../src/AggregateSessionApi/AggregateSessionApi.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getLocalServiceVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import type { ServiceActorChain } from '../../src/ServiceActorChain/ServiceActorChain.ts';
import { serviceActorChainNameUtils } from '../../src/ServiceActorChain/serviceActorChainName.ts';
import type { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import { serviceChainNameUtils } from '../../src/ServiceChain/serviceChainName.ts';
import { serviceVersionRepoNameUtils } from '../../src/ServiceVersionRepo/serviceVersionRepoName.ts';
import * as workerConfiguration from '../../src/workerConfiguration/workerConfiguration.ts';
import {
  recordReservationWorkRequests,
  resetRecordReservationWork,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';
import { testIn } from '../workerdProject.ts';

import { system } from './system.ts';

const it = testIn('service-projections');
const origin = { systemId: getInstanceSystemId(), serviceName: 'reservations' };
const release = { ...origin, serviceVersion: 1 };
const actorKey = {
  ...release,
  actorName: 'operator',
  actorVersion: 1,
  identity: { userId: 'one' },
};
const createReservation = {
  serviceName: release.serviceName,
  serviceVersion: 1,
  commandName: 'createReservation',
  contractVersion: 1,
} as const;
const sourceChain = () =>
  env.SERVICE_CHAIN.getByName(
    Effect.runSync(serviceChainNameUtils.makeName(origin)),
  );
function actorProjection() {
  const projection = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(serviceActorVersionRepoNameUtils.makeName(actorKey)),
  );
  const selectedHistory: Pick<
    ServiceActorChain,
    'readExposedCommands' | 'getCheckpoint' | 'initializeCheckpoint'
  > = env.SERVICE_ACTOR_CHAIN.getByName(
    Effect.runSync(serviceActorChainNameUtils.makeName(actorKey)),
  );
  return {
    projection,
    selectedHistory,
    subscriber: () => projection.actorVersionRepoFanoutSubscriber(release),
  };
}
const resources = shapeIds.makeDrizzleSchemaFromTable(reservation.table);

beforeEach(async () => {
  resetRecordReservationWork();
  await reset();
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});
test('a direct-only system command allocates no Actor projection or subscription', async () => {
  const source = sourceChain();
  const created = await source.executeDirectCommand({
    command: {
      ...createReservation,
      origin: 'direct',
      payload: JSON.stringify({ reservationId: 'rsv_direct', expiresAt: -1 }),
    },
  });
  expect(created.result).toMatchObject({
    _tag: 'Success',
    success: { _tag: 'Success' },
  });
  const history = await Effect.runPromise(
    getLocalServiceVersionChain({ key: release }),
  );
  const evaluated = await vi.waitUntil(async () => {
    const { result } = await history.getEvaluatedCommand({ serviceIndex: 1 });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    return result.success;
  });
  expect(evaluated).toMatchObject({
    ...createReservation,
    origin: 'direct',
    serviceIndex: 1,
  });
  expect(evaluated).not.toHaveProperty('actorName');
  expect(evaluated).not.toHaveProperty('actorVersion');
  expect(evaluated).not.toHaveProperty('claims');
  const subscribers = await runInDurableObject(history, (_, state) =>
    state.storage.sql
      .exec('select * from actorVersionRepoFanoutSubscribers')
      .toArray(),
  );
  expect(subscribers).toEqual([]);
  expect(await listDurableObjectIds(env.SERVICE_ACTOR_VERSION_REPO)).toEqual(
    [],
  );
  expect(await listDurableObjectIds(env.SERVICE_ACTOR_CHAIN)).toEqual([]);
  expect(env.SERVICE_ACTOR_EXPOSED_ARCHIVE).toBeUndefined();
});

test(`Actor projection commits resources, checkpoint and pending selected publication together at finalizedAt`, async () => {
  const {
    projection,
    selectedHistory,
    subscriber: openSubscriber,
  } = actorProjection();
  const history = await Effect.runPromise(
    getLocalServiceVersionChain({ key: release }),
  );
  await projection.awaitStartup();
  await runDurableObjectAlarm(projection);
  // Every delivery must fail at the outbox insert until we inspect the rollback.
  await runInDurableObject(projection, ({ db }: ServiceActorVersionRepo) => {
    db.run(
      sql`CREATE TRIGGER reject_selected_publication BEFORE INSERT ON exposedCommandOutbox BEGIN SELECT RAISE(ABORT, 'selected-publication-unavailable'); END`,
    );
  });
  const readProjection = () =>
    runInDurableObject(
      projection,
      ({ db, schema }: ServiceActorVersionRepo) => ({
        resources: db.select().from(resources).all(),
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.exposedCommandOutbox).all(),
      }),
    );
  await expect
    .poll(async () => (await readProjection()).head)
    .toMatchObject([{ serviceIndex: 0 }]);
  const enrolled = await readProjection();
  expect(enrolled).toMatchObject({
    resources: [],
    head: [{ serviceIndex: 0 }],
    outbox: [],
  });
  const getChain = env.SERVICE_ACTOR_CHAIN.getByName.bind(
    env.SERVICE_ACTOR_CHAIN,
  );
  const appendPublication = vi.fn(
    async (
      chain: Pick<ServiceActorChain, 'appendExposedCommands'>,
      input: Parameters<ServiceActorChain['appendExposedCommands']>[0],
    ) => {
      const reply = await chain.appendExposedCommands(input);
      if (reply.result._tag === 'Failure') return reply;
      throw new Error('Lost selected publication acknowledgement');
    },
  );
  // Recovery can look up the Actor Chain without publishing an exposed command.
  const publicationRoute = vi
    .spyOn(env.SERVICE_ACTOR_CHAIN, 'getByName')
    .mockImplementation(
      name =>
        new Proxy(getChain(name), {
          get(stub, method) {
            if (method !== 'appendExposedCommands') {
              return Reflect.get(stub, method);
            }
            return (
              input: Parameters<ServiceActorChain['appendExposedCommands']>[0],
            ) => appendPublication(stub, input);
          },
        }),
    );
  const source = sourceChain();
  const admission = await source.admitFromServiceChain({
    source: origin,
    position: { sourceIndex: 1, operationIndex: 0 },
    command: {
      ...createReservation,
      payload: '{"reservationId":"rsv_projection","expiresAt":60000}',
    },
  });
  expect(admission.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: { id: expect.stringMatching(/^cmd_reservations_/u) },
    });
  const retained = (await history.getEvaluatedCommand({ serviceIndex: 1 }))
    .result;
  if (retained._tag !== 'Success' || retained.success === null) {
    expect.fail(JSON.stringify(retained));
  }
  const command = retained.success;
  const newCommandIds = vi.spyOn(shapeIds, 'makeIdFromAbbreviation');
  const providerRequests = recordReservationWorkRequests.length;
  using subscriber = await openSubscriber();
  await expect(
    Promise.resolve(subscriber.receive({ rows: [command], lastIndex: 1 })),
  ).rejects.toThrow('Failed query: insert into "exposedCommandOutbox"');
  expect(await readProjection()).toEqual(enrolled);
  expect(appendPublication).not.toHaveBeenCalled();

  const query = makeQueryDbVersion({
    models: { reservation },
  }).findMany(reservation);
  // This test invokes the System Worker API inside the owner release's test isolate.
  using _servingSpec = vi
    .spyOn(workerConfiguration, 'readExecutingSystemSpec')
    .mockReturnValue(makeSystemSpec({ system }));

  const service = new ServiceApi({
    systemName: system.name,
    serviceName: release.serviceName,
    serviceVersion: 1,
  });
  const request: Parameters<
    Awaited<ReturnType<ServiceApi['admit']>>['readResource']
  >[0] = {
    args: [{ modelName: 'reservation', id: 'rsv_projection' }],
    traceContext: null,
  };
  const operator = { actorName: 'operator', actorVersion: 1 };
  const admitted = await service.admit({
    ...operator,
    credentials: { token: 'operator' },
  });
  expect((await admitted.readResource(request)).result).toMatchObject({
    _tag: 'Success',
    success: { id: 'rsv_projection' },
  });
  const refused = await service.admit({
    ...operator,
    credentials: { token: 'invalid' },
  });
  expect((await refused.readResource(request)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'authentication-credentials-invalid' },
  });
  const canonicalResources = await Effect.runPromise(
    getNativeSystemApi(release.systemId).executeServiceQuery({
      serviceName: release.serviceName,
      serviceVersion: release.serviceVersion,
      query,
    }),
  );
  vi.spyOn(Date, 'now').mockReturnValue(
    command.outcome.finalizedAt.getTime() + 100_000,
  );

  await runInDurableObject(projection, ({ db }: ServiceActorVersionRepo) => {
    db.run(sql`DROP TRIGGER reject_selected_publication`);
  });
  await history.onAlarm();
  await expect
    .poll(async () => (await readProjection()).head, { timeout: 4000 })
    .toMatchObject([{ serviceIndex: 1 }]);
  await runDurableObjectAlarm(projection);
  await expect
    .poll(() => appendPublication.mock.calls.length)
    .toBeGreaterThan(0);
  const pending = await readProjection();
  expect(pending.resources).toEqual(canonicalResources);
  expect(pending.resources[0]?.createdAt).toEqual(command.outcome.finalizedAt);
  const checkpoint = {
    serviceIndex: 1,
    dispositionChainHash: command.dispositionChainHash,
  };
  expect(pending.head).toEqual([
    { singletonId: 1, ...checkpoint, selectionDenied: false },
  ]);
  expect(pending.outbox).toMatchObject([{ id: command.id, ...checkpoint }]);
  const published = async () =>
    (
      await selectedHistory.readExposedCommands({
        sourceKey: actorKey,
        afterIndex: 0,
        throughIndex: 1,
        limit: 2,
      })
    ).result;
  await expect.poll(published).toMatchObject({
    _tag: 'Success',
    success: [{ id: command.id, ...checkpoint }],
  });
  expect(await readProjection()).toEqual(pending);

  expect(
    (await subscriber.receive({ rows: [command], lastIndex: 1 })).result._tag,
  ).toBe('Success');
  expect(await readProjection()).toEqual(pending);

  expect(newCommandIds).not.toHaveBeenCalled();
  expect(recordReservationWorkRequests).toHaveLength(providerRequests);
  // A background retry can clear the alarm as soon as publication resumes.
  expect(
    await runInDurableObject(projection, (_, { storage }) =>
      storage.getAlarm(),
    ),
  ).not.toBeNull();
  publicationRoute.mockRestore();
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
  await runDurableObjectAlarm(projection);
  await expect.poll(readProjection).toEqual({ ...pending, outbox: [] });
  expect(await published()).toMatchObject({
    _tag: 'Success',
    success: [{ id: command.id, ...checkpoint }],
  });
});

it('resumes paging across an owner write and publishes untouched rows when membership changes', async () => {
  const { projection: actor, selectedHistory: history } = actorProjection();
  const source = sourceChain();
  const enrollment = () =>
    runInDurableObject(actor, ({ db, schema }) => ({
      imported: db
        .select({ id: resources.id })
        .from(resources)
        .orderBy(resources.id)
        .all()
        .map(row => row.id),
      staged: db.select().from(schema.resourceChangeIndex).all().length,
      enrollment: db.select().from(schema.actorEnrollment).get(),
    }));
  // An existing reservation becomes visible when the actor's membership row arrives.
  const operator = system.services.reservations.releases[1].actors.operator;
  const selection = captureSelections(operator.db, {
    reservation: operator.db.findMany(reservation, {
      where: {
        RAW: row =>
          sql`${row.id} <> 'rsv_member' AND EXISTS (SELECT 1 FROM "reservation" WHERE "id" = 'rsv_member')`,
      },
    }),
  }).reservation;
  vi.spyOn(operator.capturedSelections.reservation, 'all').mockImplementation(
    selection.all,
  );
  const initial = await source.admitFromServiceChain({
    source: origin,
    position: { sourceIndex: 1, operationIndex: 0 },
    command: {
      ...createReservation,
      payload: '{"reservationId":"rsv_import","expiresAt":60000}',
    },
  });
  expect(initial.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  const owner = env.SERVICE_VERSION_REPO.getByName(
    Effect.runSync(serviceVersionRepoNameUtils.makeName(release)),
  );
  await runInDurableObject(owner, instance => {
    const read = instance.readPage.bind(instance);
    const prototype: Pick<typeof instance, 'readPage'> =
      Object.getPrototypeOf(instance);
    vi.spyOn(prototype, 'readPage').mockImplementationOnce(async cursor => {
      const page = await read(cursor);
      if (page.result._tag === 'Failure') return page;
      expect(page.result.success.rows).toHaveLength(1);
      return {
        ...page,
        result: {
          ...page.result,
          success: { ...page.result.success, checkpoint: null },
        },
      };
    });
  });
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
  await actor.awaitStartup();
  await runDurableObjectAlarm(actor);
  await expect
    .poll(async () => (await actor.getInitializationStatus()).result)
    .toMatchObject({
      success: { status: 'initializing' },
    });
  await expect.poll(enrollment).toMatchObject({
    staged: 1,
    imported: [],
    enrollment: { resourceId: 'rsv_import' },
  });
  const duringImport = await source.admitFromServiceChain({
    source: origin,
    position: { sourceIndex: 2, operationIndex: 0 },
    command: {
      ...createReservation,
      payload: '{"reservationId":"rsv_duringImport","expiresAt":60000}',
    },
  });
  expect(duringImport.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  await evictDurableObject(actor);
  const getChain = env.SERVICE_ACTOR_CHAIN.getByName.bind(
    env.SERVICE_ACTOR_CHAIN,
  );
  const loseReady = vi
    .spyOn(env.SERVICE_ACTOR_CHAIN, 'getByName')
    .mockImplementation(
      name =>
        new Proxy(getChain(name), {
          get(stub, method) {
            if (method !== 'notifyReady') return Reflect.get(stub, method);
            return async () => {
              loseReady.mockRestore();
              throw new Error('Ready acknowledgement lost');
            };
          },
        }),
    );
  await actor.awaitStartup();
  await runDurableObjectAlarm(actor);
  await expect
    .poll(async () => (await actor.getInitializationStatus()).result)
    .toMatchObject({
      success: { status: 'ready' },
    });
  await evictDurableObject(actor);
  await actor.awaitStartup();
  await runDurableObjectAlarm(actor);
  await expect.poll(enrollment).toMatchObject({
    imported: ['rsv_duringImport', 'rsv_import'],
    staged: 0,
    enrollment: { caughtUpThrough: 2, ready: true, notified: true },
  });
  expect(
    (await history.getCheckpoint({ sourceKey: actorKey, index: 2 })).result,
  ).toMatchObject({ success: { ownerIndex: 2 } });
  vi.mocked(Date.now).mockRestore();
  const membership = await source.admitFromServiceChain({
    source: origin,
    position: { sourceIndex: 3, operationIndex: 0 },
    command: {
      ...createReservation,
      payload: '{"reservationId":"rsv_member","expiresAt":60000}',
    },
  });
  expect(membership.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(3)).result._tag).toBe('Success');
  await expect
    .poll(async () => {
      const { result } = await history.readExposedCommands({
        sourceKey: actorKey,
        afterIndex: 2,
        throughIndex: 3,
        limit: 1,
      });
      if (result._tag === 'Failure') throw new Error(result.failure.code);
      return result.success.map(({ serviceIndex, delta }) => ({
        serviceIndex,
        visible: delta.upserted.map(resource => resource.id).sort(),
        deleted: delta.deleted,
      }));
    })
    .toEqual([
      {
        serviceIndex: 3,
        visible: ['rsv_duringImport', 'rsv_import'],
        deleted: [],
      },
    ]);
});

it('reports a conflicting first checkpoint as a terminal initialization failure', async () => {
  const { projection: actor, selectedHistory: history } = actorProjection();
  const prior = { caughtUpThrough: 1, dispositionChainHash: 'a'.repeat(64) };
  expect(
    (
      await history.initializeCheckpoint({
        sourceKey: actorKey,
        checkpoint: prior,
      })
    ).result._tag,
  ).toBe('Success');
  await actor.awaitStartup();
  await runDurableObjectAlarm(actor);
  await expect
    .poll(async () => (await actor.getInitializationStatus()).result)
    .toMatchObject({
      success: { status: 'failed', code: 'actor-initial-checkpoint-conflict' },
    });
  expect(
    (await history.getCheckpoint({ sourceKey: actorKey, index: 1 })).result,
  ).toMatchObject({
    success: {
      ownerIndex: 1,
      dispositionChainHash: prior.dispositionChainHash,
    },
  });
});

it('reports a SQLite constraint conflict during final install and preserves the existing head', async () => {
  const { projection: actor } = actorProjection();
  const existing = {
    singletonId: 1,
    selectionDenied: true,
    serviceIndex: 3,
    dispositionChainHash: 'b'.repeat(64),
  };
  await actor.awaitStartup();
  await runInDurableObject(actor, ({ db, schema }) => {
    db.insert(schema.materializationHead).values(existing).run();
  });
  await runDurableObjectAlarm(actor);
  await expect
    .poll(async () => (await actor.getInitializationStatus()).result)
    .toMatchObject({
      success: { status: 'failed', code: 'actor-resource-install-conflict' },
    });
  expect(
    await runInDurableObject(actor, ({ db, schema }) =>
      db.select().from(schema.materializationHead).all(),
    ),
  ).toEqual([existing]);
});

it('constructs AggregateSessionApi with snapshot access and no administrative Service reads', () => {
  const api = new AggregateSessionApi({
    systemId: getInstanceSystemId(),
    aggregateName: 'account',
    aggregateVersion: 1,
    aggregateId: 'acc_session',
    actorName: 'viewer',
    actorVersion: 1,
    claims: {
      aggregateId: 'acc_session',
      identity: { userId: 'one' },
      claims: {},
      identityBindings: {},
      projection: {},
    },
    sessionName: 'reader',
    aggregateSessionLock: {
      aggregateName: 'account',
      aggregateVersion: 1,
      identity: encodeShape(makeIdentity({ userId: primitives.text() })),
      identityBindings: {},
      sessionName: 'reader',
      origin: {
        kind: 'actor',
        actorName: 'viewer',
        actorVersion: 1,
      },
      contracts: {},
      models: {},
    },
  });
  expect('executeServiceQuery' in api).toBe(false);
  expect(typeof api.getSnapshot).toBe('function');
});

it('rejects a malformed initialization failure before notifying waiting sockets', async () => {
  const chain = env.SERVICE_ACTOR_CHAIN.getByName(
    Effect.runSync(serviceActorChainNameUtils.makeName(actorKey)),
  );
  expect(
    (await chain.notifyInitializationFailed({ sourceKey: actorKey, code: '' }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'actor-initialization-status-invalid' },
  });
});
