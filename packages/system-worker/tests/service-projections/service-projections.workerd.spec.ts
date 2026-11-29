import {
  captureSelections,
  makeQueryDbVersion,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import * as shapeIds from '@zerospin/shapes';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AggregateSessionApi } from '../../src/AggregateSessionApi/AggregateSessionApi.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getServiceVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { ServiceActorVersionChain } from '../../src/ServiceActorVersionChain/ServiceActorVersionChain.ts';
import { serviceActorVersionChainNameUtils } from '../../src/ServiceActorVersionChain/serviceActorVersionChainName.ts';
import { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { ServiceAgentVersionChain } from '../../src/ServiceAgentVersionChain/ServiceAgentVersionChain.ts';
import type { ServiceAgentVersionRepo } from '../../src/ServiceAgentVersionRepo/ServiceAgentVersionRepo.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import { serviceVersionRepoNameUtils } from '../../src/ServiceVersionRepo/serviceVersionRepoName.ts';
import * as workerConfiguration from '../../src/workerConfiguration/workerConfiguration.ts';
import {
  recordReservationWorkRequests,
  resetRecordReservationWork,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { system } from './system.ts';

beforeEach(() => {
  resetRecordReservationWork();
});

type IProjection = ServiceActorVersionRepo | ServiceAgentVersionRepo;
type ISelectedChain = ServiceActorVersionChain | ServiceAgentVersionChain;

const resources = shapeIds.makeDrizzleSchemaFromTable(reservation.table);

beforeEach(async () => {
  await reset();
  const systemRepo = env.SYSTEM_REPO.getByName('sys_servicePublication');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
});
afterEach(() => vi.restoreAllMocks());

it.each(['actor', 'agent'] as const)(
  '%s projection commits resources, checkpoint and pending selected publication together at finalizedAt',
  async recipient => {
    const owner = {
      systemId: 'sys_servicePublication' as const,
      serviceName: 'reservations',
      serviceVersion: 1,
    };
    const actorKey = {
      ...owner,
      actorName: 'operator',
      actorVersion: 1,
      userId: 'one',
    };
    const projection =
      recipient === 'actor'
        ? env.SERVICE_ACTOR_VERSION_REPO.getByName(
            Effect.runSync(serviceActorVersionRepoNameUtils.makeName(actorKey)),
          )
        : env.SERVICE_AGENT_VERSION_REPO.getByName(
            'sagr_sys_servicePublication/reservations/1/projectionReader/1',
          );
    const selectedHistory =
      recipient === 'actor'
        ? env.SERVICE_ACTOR_VERSION_CHAIN.getByName(
            Effect.runSync(
              serviceActorVersionChainNameUtils.makeName(actorKey),
            ),
          )
        : env.SERVICE_AGENT_VERSION_CHAIN.getByName(
            'sagc_sys_servicePublication/reservations/1/projectionReader/1',
          );
    const history = await Effect.runPromise(
      getServiceVersionChain({ key: owner }),
    );
    if (recipient === 'actor') {
      await runInDurableObject(history, async (instance, { storage }) => {
        // Deliver the retained page explicitly so the fault is caught within the projection.
        vi.spyOn(instance.actorVersionRepoFanout, 'wake').mockReturnValue(
          Effect.void,
        );
        vi.spyOn(instance.agentVersionRepoFanout, 'wake').mockReturnValue(
          Effect.void,
        );
        await storage.deleteAlarm();
      });
    }
    await projection.awaitStartup();
    if (recipient === 'actor') {
      await runDurableObjectAlarm(projection);
      await runInDurableObject(history, (_, { storage }) =>
        storage.deleteAlarm(),
      );
    }
    const publication = vi
      .spyOn(
        recipient === 'actor'
          ? ServiceActorVersionChain.prototype
          : ServiceAgentVersionChain.prototype,
        'appendExposedCommands',
      )
      .mockRejectedValue(new Error('Selected history publication unavailable'));

    const source = env.SERVICE_CHAIN.getByName(
      'sc_sys_servicePublication/reservations',
    );
    expect(
      (
        await source.admitFromServiceChain({
          source: {
            systemId: 'sys_servicePublication',
            serviceName: 'reservations',
          },
          position: { sourceIndex: 1, operationIndex: 0 },
          command: {
            id: 'cmd_projection',
            commandName: 'createReservation',
            contractVersion: 1,
            payload: JSON.stringify({
              reservationId: 'rsv_projection',
              expiresAt: 60_000,
            }),
            serviceName: 'reservations',
            serviceVersion: 1,
            kind: 'system',
          },
        })
      ).result._tag,
    ).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(
        async () =>
          (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
      )
      .toMatchObject({ _tag: 'Success', success: { id: 'cmd_projection' } });
    const retained = (await history.getEvaluatedCommand({ serviceIndex: 1 }))
      .result;
    if (retained._tag !== 'Success' || retained.success === null) {
      expect.fail(JSON.stringify(retained));
    }
    const command = retained.success;
    const newCommandIds = vi.spyOn(shapeIds, 'makeIdFromAbbreviation');
    const providerRequests = recordReservationWorkRequests.length;
    if (recipient === 'actor') {
      await runInDurableObject(history, (_, { storage }) =>
        storage.deleteAlarm(),
      );
    }
    const query = makeQueryDbVersion({
      models: { reservation },
    }).query.reservation.findMany();
    // This test invokes the System Worker API inside the owner release's test isolate.
    using _servingSpec = vi
      .spyOn(workerConfiguration, 'readExecutingSystemSpec')
      .mockReturnValue(makeSystemSpec({ system }));
    if (recipient === 'actor') {
      const service = new ServiceApi({
        systemName: system.name,
        serviceName: owner.serviceName,
        serviceVersion: 1,
      });
      const request: Parameters<
        Awaited<ReturnType<ServiceApi['admit']>>['readResource']
      >[0] = {
        args: [{ modelName: 'reservation', id: 'rsv_projection' }],
        traceContext: null,
      };
      const admit = (token: string) =>
        service.admit({
          actorName: 'operator',
          actorVersion: 1,
          credentials: { token },
        });
      expect(
        (await (await admit('operator')).readResource(request)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { id: 'rsv_projection' },
      });
      expect(
        (await (await admit('invalid')).readResource(request)).result._tag,
      ).toBe('Failure');
    }
    const canonicalResources = await Effect.runPromise(
      getNativeSystemApi(owner.systemId).executeServiceQuery({
        serviceName: owner.serviceName,
        serviceVersion: owner.serviceVersion,
        query,
      }),
    );
    vi.spyOn(Date, 'now').mockReturnValue(
      command.outcome.finalizedAt.getTime() + 100_000,
    );

    await runInDurableObject(projection, ({ db }: IProjection) => {
      db.run(
        sql`CREATE TRIGGER reject_selected_publication BEFORE INSERT ON exposedCommandOutbox BEGIN SELECT RAISE(ABORT, 'selected-publication-unavailable'); END`,
      );
    });
    await runInDurableObject(projection, async (instance: IProjection) => {
      const subscriber =
        instance instanceof ServiceActorVersionRepo
          ? instance.actorVersionRepoFanoutSubscriber(owner)
          : instance.agentVersionRepoFanoutSubscriber(owner);
      await expect(
        subscriber.receive({ rows: [command], lastIndex: 1 }),
      ).rejects.toThrow('Failed query');
    });
    expect(
      await runInDurableObject(projection, ({ db, schema }: IProjection) => ({
        resources: db.select().from(resources).all(),
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.exposedCommandOutbox).all(),
      })),
    ).toMatchObject({
      resources: [],
      head: recipient === 'actor' ? [{ serviceIndex: 0 }] : [],
      outbox: [],
    });

    await runInDurableObject(projection, ({ db }: IProjection) => {
      db.run(sql`DROP TRIGGER reject_selected_publication`);
    });
    using subscriber =
      recipient === 'actor'
        ? await env.SERVICE_ACTOR_VERSION_REPO.getByName(
            Effect.runSync(serviceActorVersionRepoNameUtils.makeName(actorKey)),
          ).actorVersionRepoFanoutSubscriber(owner)
        : await env.SERVICE_AGENT_VERSION_REPO.getByName(
            'sagr_sys_servicePublication/reservations/1/projectionReader/1',
          ).agentVersionRepoFanoutSubscriber(owner);
    expect(
      (await subscriber.receive({ rows: [command], lastIndex: 1 })).result._tag,
    ).toBe('Success');
    await expect.poll(() => publication.mock.calls.length).toBeGreaterThan(0);
    const pending = await runInDurableObject(
      projection,
      ({ db, schema }: IProjection) => ({
        resources: db.select().from(resources).all(),
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.exposedCommandOutbox).all(),
      }),
    );
    expect(pending.resources).toEqual(canonicalResources);
    expect(pending.resources[0]?.createdAt).toEqual(
      command.outcome.finalizedAt,
    );
    expect(pending.head).toEqual([
      {
        singletonId: 1,
        serviceIndex: 1,
        dispositionChainHash: command.dispositionChainHash,
      },
    ]);
    expect(pending.outbox).toMatchObject([
      {
        id: command.id,
        serviceIndex: 1,
        dispositionChainHash: command.dispositionChainHash,
      },
    ]);
    expect(
      await runInDurableObject(
        selectedHistory,
        ({ db, schema }: ISelectedChain) =>
          db.select().from(schema.exposedCommands).all(),
      ),
    ).toEqual([]);

    expect(
      (await subscriber.receive({ rows: [command], lastIndex: 1 })).result._tag,
    ).toBe('Success');
    expect(
      await runInDurableObject(projection, ({ db, schema }: IProjection) => ({
        resources: db.select().from(resources).all(),
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.exposedCommandOutbox).all(),
      })),
    ).toEqual(pending);

    expect(newCommandIds).not.toHaveBeenCalled();
    expect(recordReservationWorkRequests).toHaveLength(providerRequests);
    publication.mockRestore();
    await runInDurableObject(projection, (_, { storage }) =>
      storage.setAlarm(Date.now() + 60_000),
    );
    await runDurableObjectAlarm(projection);
    await expect
      .poll(() =>
        runInDurableObject(projection, ({ db, schema }: IProjection) =>
          db.select().from(schema.exposedCommandOutbox).all(),
        ),
      )
      .toEqual([]);
    // Actor history may already have moved into its archive after acknowledgement.
    expect(
      await selectedHistory.getBrowserCommands({
        afterServiceIndex: 0,
        models: {},
      }),
    ).toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          serviceIndex: 1,
          commands: pending.outbox.map(
            ({ id, serviceIndex, dispositionChainHash, commandName }) => ({
              id,
              serviceIndex,
              dispositionChainHash,
              commandName,
            }),
          ),
        },
      },
    });
  },
);

it('resumes paging across an owner write and publishes untouched rows when membership changes', async () => {
  const key = {
    systemId: 'sys_servicePublication',
    serviceName: 'reservations',
    serviceVersion: 1,
    actorName: 'operator',
    actorVersion: 1,
    userId: 'one',
  };
  const source = env.SERVICE_CHAIN.getByName(
    'sc_sys_servicePublication/reservations',
  );
  async function createReservation(
    serviceIndex: number,
    reservationId: string,
  ) {
    expect(
      (
        await source.admitFromServiceChain({
          source: { systemId: key.systemId, serviceName: key.serviceName },
          position: { sourceIndex: serviceIndex, operationIndex: 0 },
          command: {
            kind: 'system',
            id: `cmd_import${serviceIndex}`,
            serviceName: key.serviceName,
            serviceVersion: 1,
            commandName: 'createReservation',
            contractVersion: 1,
            payload: JSON.stringify({ reservationId, expiresAt: 60_000 }),
          },
        })
      ).result._tag,
    ).toBe('Success');
    expect(
      (await source.executeCommandsThrough(serviceIndex)).result._tag,
    ).toBe('Success');
  }

  // An existing reservation becomes visible when the actor's membership row arrives.
  const operator = system.services.reservations.releases[1].actors.operator;
  const selection = captureSelections(operator.db, {
    reservation: operator.db.query.reservation.findMany({
      where: {
        RAW: row =>
          sql`${row.id} <> 'rsv_member' AND EXISTS (SELECT 1 FROM "reservation" WHERE "id" = 'rsv_member')`,
      },
    }),
  }).reservation;
  vi.spyOn(operator.capturedSelections.reservation, 'all').mockImplementation(
    selection.all,
  );
  await createReservation(1, 'rsv_import');
  const owner = env.SERVICE_VERSION_REPO.getByName(
    Effect.runSync(serviceVersionRepoNameUtils.makeName(key)),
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
  const actor = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(serviceActorVersionRepoNameUtils.makeName(key)),
  );
  await actor.awaitStartup();
  await runDurableObjectAlarm(actor);
  expect((await actor.getInitializationStatus()).result).toMatchObject({
    success: { status: 'initializing' },
  });
  expect(
    await runInDurableObject(actor, ({ db, schema }) => ({
      staged: db.select().from(schema.resourceChangeIndex).all().length,
      resources: db.select().from(resources).all().length,
      cursor: db.select().from(schema.actorEnrollment).get()?.resourceId,
    })),
  ).toEqual({ staged: 1, resources: 0, cursor: 'rsv_import' });

  await createReservation(2, 'rsv_duringImport');
  await evictDurableObject(actor);
  vi.spyOn(
    ServiceActorVersionChain.prototype,
    'notifyReady',
  ).mockRejectedValueOnce(new Error('Ready acknowledgement lost'));
  await actor.awaitStartup();
  await expect(runDurableObjectAlarm(actor)).rejects.toThrow();
  expect((await actor.getInitializationStatus()).result).toMatchObject({
    success: { status: 'ready' },
  });
  await evictDurableObject(actor);
  await actor.awaitStartup();
  await runDurableObjectAlarm(actor);
  expect(
    await runInDurableObject(actor, ({ db, schema }) => ({
      imported: db
        .select()
        .from(resources)
        .all()
        .map(resource => resource.id)
        .sort(),
      staged: db.select().from(schema.resourceChangeIndex).all().length,
      enrollment: db.select().from(schema.actorEnrollment).get(),
    })),
  ).toMatchObject({
    imported: ['rsv_duringImport', 'rsv_import'],
    staged: 0,
    enrollment: { caughtUpThrough: 2, ready: true, notified: true },
  });

  const history = env.SERVICE_ACTOR_VERSION_CHAIN.getByName(
    Effect.runSync(serviceActorVersionChainNameUtils.makeName(key)),
  );
  expect(
    (await history.getCheckpoint({ serviceIndex: 2 })).result,
  ).toMatchObject({ success: { serviceIndex: 2 } });
  await createReservation(3, 'rsv_member');
  await expect
    .poll(async () => {
      const { result } = await runInDurableObject(history, instance =>
        instance.getBrowserCommands({
          afterServiceIndex: 2,
          models: { reservation: true },
        }),
      );
      if (result._tag === 'Failure') throw new Error(result.failure.code);
      return result.success.commands.map(({ serviceIndex, delta }) => ({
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
  const key = {
    systemId: 'sys_servicePublication',
    serviceName: 'reservations',
    serviceVersion: 1,
    actorName: 'operator',
    actorVersion: 1,
    userId: 'one',
  };
  const actor = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(serviceActorVersionRepoNameUtils.makeName(key)),
  );
  const history = env.SERVICE_ACTOR_VERSION_CHAIN.getByName(
    Effect.runSync(serviceActorVersionChainNameUtils.makeName(key)),
  );
  const prior = { caughtUpThrough: 1, dispositionChainHash: 'a'.repeat(64) };
  expect((await history.initializeCheckpoint(prior)).result._tag).toBe(
    'Success',
  );
  await actor.awaitStartup();
  await runDurableObjectAlarm(actor);
  expect((await actor.getInitializationStatus()).result).toMatchObject({
    success: { status: 'failed', code: 'actor-initial-checkpoint-conflict' },
  });
  expect(
    (await history.getCheckpoint({ serviceIndex: 1 })).result,
  ).toMatchObject({
    success: {
      serviceIndex: 1,
      dispositionChainHash: prior.dispositionChainHash,
    },
  });
});

it('reports a SQLite constraint conflict during final install and preserves the existing head', async () => {
  const actor = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(
      serviceActorVersionRepoNameUtils.makeName({
        systemId: 'sys_servicePublication',
        serviceName: 'reservations',
        serviceVersion: 1,
        actorName: 'operator',
        actorVersion: 1,
        userId: 'one',
      }),
    ),
  );
  const existing = {
    singletonId: 1,
    serviceIndex: 3,
    dispositionChainHash: 'b'.repeat(64),
  };
  await runInDurableObject(actor, ({ db, schema }) => {
    db.insert(schema.materializationHead).values(existing).run();
  });
  await runDurableObjectAlarm(actor);
  expect((await actor.getInitializationStatus()).result).toMatchObject({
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
    systemId: 'sys_servicePublication',
    aggregateName: 'account',
    aggregateVersion: 1,
    aggregateId: 'acc_session',
    actorName: 'viewer',
    actorVersion: 1,
    claims: { aggregateId: 'acc_session', userId: 'one' },
    sessionName: 'reader',
    aggregateSessionLock: {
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
