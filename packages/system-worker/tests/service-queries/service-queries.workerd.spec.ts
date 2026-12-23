import {
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeTelemetryCollector, makeTelemetryLayer } from '@zerospin/logger';
import * as serviceQuery from '@zerospin/owner-release-worker/ServiceVersionRepo/executeServiceQuery/executeServiceQuery';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runInDurableObject } from 'cloudflare:test';
import { env, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import * as actorResources from '../../src/serviceProjection/readServiceResources.ts';
import { ServiceSessionApi } from '../../src/ServiceSessionApi/ServiceSessionApi.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { reservationsV1 } from './reservationsV1.ts';
import { reservationsV2 } from './reservationsV2.ts';
import { system } from './system.ts';

it('reads declared ServiceVersionRepo rows through native queries and rejects an undeclared model', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');

  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const repo = env.SERVICE_VERSION_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/1`,
  );
  expect(
    (
      await source.admitFromServiceChain({
        source: {
          systemId: getInstanceSystemId(),
          serviceName: 'reservations',
        },
        position: { sourceIndex: 1, operationIndex: 0 },
        command: {
          commandName: 'createReservation',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_queries',
            expiresAt: 60_000,
          }),
          serviceName: 'reservations',
          serviceVersion: 1,
          kind: 'system',
        },
      })
    ).result._tag,
  ).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');

  const resources = makeDrizzleSchemaFromTable(reservation.table);
  const stored = await runInDurableObject(repo, ({ db }) =>
    db.select().from(resources).all(),
  );
  expect(stored).toMatchObject([{ id: 'rsv_queries', expiresAt: 60_000 }]);

  const queries = makeQueryDbVersion({ models: reservationsV1.models });
  const selection = queries.findMany(reservation, {
    columns: { id: true, expiresAt: true, createdAt: true },
  });
  const api = getNativeSystemApi(getInstanceSystemId());
  expect(
    await Effect.runPromise(
      api
        .executeServiceQuery({
          serviceName: 'reservations',
          serviceVersion: 3,
          query: selection,
        })
        .pipe(Effect.flip),
    ),
  ).toMatchObject({ code: 'listed versions-not-found' });
  const collector = makeTelemetryCollector();
  const rows = await Effect.runPromise(
    api
      .executeServiceQuery({
        serviceName: 'reservations',
        serviceVersion: 1,
        query: selection,
      })
      .pipe(
        Effect.withSpan('serviceQueries.readReservations'),
        Effect.provide(makeTelemetryLayer(collector)),
      ),
  );
  expect(rows).toEqual(
    stored.map(({ id, expiresAt, createdAt }) => ({
      id,
      expiresAt,
      createdAt: new Date(createdAt),
    })),
  );
  expect(collector.flush().links.length).toBeGreaterThan(0);
  expect(
    await Effect.runPromise(
      api.executeServiceQuery({
        serviceName: 'reservations',
        serviceVersion: 1,
        query: queries.findFirst(reservation, {
          where: { id: { eq: 'rsv_missing' } },
        }),
      }),
    ),
  ).toBeUndefined();
  expect(
    await Effect.runPromise(
      api.executeServiceQuery({
        serviceName: 'reservations',
        serviceVersion: 1,
        query: queries.findMany(reservation, {
          where: { id: { eq: 'rsv_missing' } },
        }),
      }),
    ),
  ).toEqual([]);
  expect(
    (
      await runInDurableObject(repo, instance =>
        instance.executeServiceQuery({
          ...prepareReadQuery(selection).request,
          modelName: 'undeclared',
        }),
      )
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-query-execution-failed' },
  });
  const ref = {
    serviceName: reservationsV2.name,
    serviceVersion: reservationsV2.version,
  };
  const outcome = await Effect.runPromise(
    api.executeServiceCommand(reservationsV2, {
      contractName: 'createReservation',
      payload: { reservationId: 'rsv_with_note', expiresAt: 120_000 },
    }),
  );
  expect(outcome.result._tag).toBe('Success');

  // Only release 2 creates a note. Release 1 also declares an unrelated model.
  const options = {
    where: { notes: { id: { eq: 'rnt_rsv_with_note' } } },
    columns: { id: true },
  } as const;
  const query = queries.findMany(reservation, {
    ...options,
    with: { notes: { columns: { id: true } } },
  });
  expect(
    await Effect.runPromise(
      api.executeServiceQuery({ ...ref, serviceVersion: 1, query }),
    ),
  ).toEqual([]);
  expect(
    await Effect.runPromise(api.executeServiceQuery({ ...ref, query })),
  ).toEqual([{ id: 'rsv_with_note', notes: [{ id: 'rnt_rsv_with_note' }] }]);

  const filterRead = prepareReadQuery(
    queries.findMany(reservation, options),
  ).request;
  expect(Object.keys(filterRead.models).sort()).toEqual([
    'reservation',
    'reservationNote',
  ]);
  await runInDurableObject(repo, async instance => {
    using prepare = vi.spyOn(instance.db._.session, 'prepareQuery');
    for (const invalid of [
      {
        ...filterRead,
        models: {
          ...filterRead.models,
          reservationNote: {
            ...filterRead.models.reservationNote!,
            version: 2,
          },
        },
      },
      {
        ...prepareReadQuery(selection).request,
        config: { raw: 'unsupported' },
      },
      {
        ...prepareReadQuery(selection).request,
        config: { where: { id: { ilike: 'rsv%' } } },
      },
    ]) {
      expect(
        (await instance.executeServiceQuery(invalid)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-query-execution-failed' },
      });
    }
    expect(
      prepare.mock.calls.filter(([, , , method]) => method === 'values'),
    ).toEqual([]);
  });
  expect(
    await Effect.runPromise(
      api.executeServiceQuery({
        ...ref,
        serviceVersion: 1,
        query: queries.findFirst(reservation, {
          where: { id: { eq: 'rsv_queries' } },
          columns: { expiresAt: true },
        }),
      }),
    ),
  ).toEqual({ expiresAt: 60_000 });
});

async function openReservationReads() {
  const catalog = env.SYSTEM_REPO.getByName('system');
  await Effect.runPromise(
    readRpcEnvelope(
      await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
    ),
  );
  const release = { serviceName: 'reservations', serviceVersion: 1 };
  const repoName = `svr_${getInstanceSystemId()}/reservations/1`;
  const repo = env.SERVICE_VERSION_REPO.getByName(repoName);
  const db = makeQueryDbVersion({ models: { reservation } });
  const query = prepareReadQuery(db.findMany(reservation)).request;
  const active = () =>
    catalog
      .reconcileReleaseUse(release)
      .then(reply => Effect.runPromise(readRpcEnvelope(reply)));
  return { catalog, release, repoName, repo, query, active };
}

it('routes a hosted query to the exact Service release without transferring a Repo', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  await Effect.runPromise(
    readRpcEnvelope(
      await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
    ),
  );
  const release = {
    serviceName: reservationsV2.name,
    serviceVersion: reservationsV2.version,
  };
  const key = { ...release, systemId: getInstanceSystemId() };
  const binding = getOwnerReleaseBindingName(key);
  const db = makeQueryDbVersion({ models: reservationsV2.models });
  const query = db.findMany(reservation, {
    where: { id: { eq: 'rsv_hosted_missing' } },
  });
  const api = getNativeSystemApi(key.systemId);
  // Use the real V2 Worker as the sole route, without Instance-side namespace or release bindings.
  await withEnv(
    {
      ...env,
      SERVICE_VERSION_REPO: undefined,
      [binding]: undefined,
      ZEROSPIN_HOSTED_INSTANCE_ROUTING: env[binding],
    },
    async () => {
      expect(
        await Effect.runPromise(api.executeServiceQuery({ ...release, query })),
      ).toEqual([]);
      const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING!;
      const started = await routing.awaitServiceStartup(key);
      expect(started.result._tag).toBe('Success');
      await expect(
        Promise.resolve(
          routing.awaitServiceStartup({ ...key, serviceVersion: 1 }),
        ),
      ).rejects.toThrow('must belong');
      const failure = await routing.executeServiceQuery(key, {
        ...prepareReadQuery(query).request,
        modelName: 'undeclared',
      });
      expect(failure.result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-query-execution-failed' },
      });
      expect(failure.telemetry.spans.length).toBeGreaterThan(0);
    },
  );
});

it('keeps one registration for two overlapping pinned reads until the last returns', async () => {
  const { release, repoName, repo, query, active } =
    await openReservationReads();
  const executeQuery = serviceQuery.executeServiceQuery;
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  using queryCalls = vi
    .spyOn(serviceQuery, 'executeServiceQuery')
    .mockImplementationOnce(props =>
      Effect.promise(() => first.promise).pipe(
        Effect.andThen(executeQuery(props)),
      ),
    )
    .mockImplementationOnce(props =>
      Effect.promise(() => second.promise).pipe(
        Effect.andThen(executeQuery(props)),
      ),
    );
  const firstRead = runInDurableObject(repo, instance =>
    instance.executeServiceQuery(query),
  );
  await expect.poll(() => queryCalls.mock.calls.length).toBe(1);
  const secondRead = runInDurableObject(repo, instance =>
    instance.executeServiceQuery(query),
  );
  await expect.poll(() => queryCalls.mock.calls.length).toBe(2);
  try {
    const blockers = await active();
    expect(blockers).toEqual([
      {
        release,
        repoName,
        repoType: 'ServiceVersionRepo',
        durableObjectId: repo.id.toString(),
        registrationId: expect.any(String),
        status: 'active',
        reads: [{ method: 'executeServiceQuery', count: 2 }],
      },
    ]);
    first.resolve();
    expect((await firstRead).result._tag).toBe('Success');
    expect(await active()).toEqual([
      { ...blockers[0], reads: [{ method: 'executeServiceQuery', count: 1 }] },
    ]);
  } finally {
    first.resolve();
    second.resolve();
  }
  expect((await secondRead).result._tag).toBe('Success');
  using inspectAfterRelease = vi.spyOn(
    ServiceVersionRepo.prototype,
    'inspectPinnedReads',
  );
  expect(await active()).toEqual([]);
  expect(inspectAfterRelease).not.toHaveBeenCalled();
});

it('fences delayed cleanup and keeps an unreachable read owner identifiable', async () => {
  const { catalog, release, repoName, repo, query, active } =
    await openReservationReads();
  const executeQuery = serviceQuery.executeServiceQuery;
  using queryCall = vi
    .spyOn(serviceQuery, 'executeServiceQuery')
    .mockReturnValueOnce(Effect.never);
  const interrupted = runInDurableObject(repo, instance =>
    instance.executeServiceQuery(query),
  );
  const rejectedRead = expect(interrupted).rejects.toThrow();
  await expect.poll(() => queryCall.mock.calls.length).toBe(1);
  const [live] = await active();
  if (!live || live.status !== 'active') {
    throw new Error('Expected the running read registration');
  }
  const { reads: _reads, status: _status, ...previous } = live;
  using inspection = vi
    .spyOn(ServiceVersionRepo.prototype, 'inspectPinnedReads')
    .mockRejectedValueOnce(new Error('Owner offline'));
  expect(await active()).toEqual([{ ...previous, status: 'unreachable' }]);
  await expect(
    runInDurableObject(repo, (_instance, state) =>
      state.abort('Interrupted read'),
    ),
  ).rejects.toThrow();
  await rejectedRead;

  let examined = false;
  const sendReply = Promise.withResolvers<void>();
  inspection.mockRestore();
  const inspect = ServiceVersionRepo.prototype.inspectPinnedReads;
  using _delayedInspection = vi
    .spyOn(ServiceVersionRepo.prototype, 'inspectPinnedReads')
    .mockImplementationOnce(
      async function (this: ServiceVersionRepo, registrationId) {
        const reply = await inspect.call(this, registrationId);
        examined = true;
        await sendReply.promise;
        return reply;
      },
    );
  const pendingCleanup = active();
  await expect.poll(() => examined).toBe(true);
  const complete = Promise.withResolvers<void>();
  queryCall.mockImplementationOnce(props =>
    Effect.promise(() => complete.promise).pipe(
      Effect.andThen(executeQuery(props)),
    ),
  );
  const read = runInDurableObject(
    env.SERVICE_VERSION_REPO.getByName(repoName),
    instance => instance.executeServiceQuery(query),
  );
  await expect.poll(() => queryCall.mock.calls.length).toBe(2);
  try {
    sendReply.resolve();
    expect(await pendingCleanup).toEqual([]);
    expect((await catalog.releaseReleaseUse(previous)).result._tag).toBe(
      'Success',
    );
    expect(await active()).toEqual([
      {
        release,
        repoName,
        repoType: 'ServiceVersionRepo',
        durableObjectId: previous.durableObjectId,
        registrationId: expect.not.stringMatching(previous.registrationId),
        status: 'active',
        reads: [{ method: 'executeServiceQuery', count: 1 }],
      },
    ]);
  } finally {
    sendReply.resolve();
    complete.resolve();
  }
  expect((await read).result._tag).toBe('Success');
  expect(await active()).toEqual([]);
});

it('protects reads and authorization on an issued Service access handle through the execution semaphore', async () => {
  const { catalog, release, repo, repoName } = await openReservationReads();
  const access = await new ServiceApi({
    systemName: system.name,
    ...release,
  }).admit({
    actorName: 'auditor',
    actorVersion: 1,
    credentials: { token: 'operator' },
  });
  const resource: Parameters<typeof access.readResource>[0] = {
    args: [{ modelName: 'reservation', id: 'rsv_missing' }],
    traceContext: null,
  };
  const authorization = {
    sessionName: 'audit',
    serviceSessionLock: {
      sessionName: 'audit',
      actorName: 'auditor',
      actorVersion: 1,
      models: {},
      contracts: {},
    },
  };
  const finish = Promise.withResolvers<void>();
  const select = actorResources.readServiceResources;
  using selection = vi
    .spyOn(actorResources, 'readServiceResources')
    .mockImplementationOnce((...args) =>
      Effect.promise(() => finish.promise).pipe(
        Effect.andThen(select(...args)),
      ),
    );
  const first = access.readResource(resource);
  try {
    await expect.poll(() => selection.mock.calls.length).toBe(1);
    const second = access.readResource(resource);
    const session = access.authorize(authorization);
    await expect
      .poll(async () => (await catalog.retireRelease(release)).result)
      .toMatchObject({
        _tag: 'Success',
        success: {
          status: 'blocked',
          blockers: [
            {
              status: 'active',
              repoType: 'ServiceVersionRepo',
              repoName,
              durableObjectId: repo.id.toString(),
              reads: expect.arrayContaining([
                { method: 'readActorResource', count: 2 },
                { method: 'authorizeServiceSession', count: 1 },
              ]),
            },
          ],
        },
      });
    expect(selection).toHaveBeenCalledTimes(1);
    finish.resolve();
    expect((await first).result).toEqual({ _tag: 'Success', success: null });
    expect((await second).result).toEqual({ _tag: 'Success', success: null });
    expect(await session).toBeInstanceOf(ServiceSessionApi);
  } finally {
    finish.resolve();
  }
  expect((await catalog.retireRelease(release)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release },
  });
  const retired = {
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  };
  expect((await access.readResource(resource)).result).toMatchObject(retired);
  expect(selection).toHaveBeenCalledTimes(2);
  const refused = await access.authorize(authorization);
  expect(
    (
      await refused.getBrowserCommands({
        args: [{ serviceVersion: 1, afterServiceIndex: 0 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject(retired);
});
