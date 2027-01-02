import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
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
import { encodeShape, primitives } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset, runInDurableObject } from 'cloudflare:test';
import { env, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { beforeEach, expect, it, vi } from 'vitest';

import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import * as actorResources from '../../src/serviceProjection/readServiceResources.ts';
import { ServiceSessionApi } from '../../src/ServiceSessionApi/ServiceSessionApi.ts';
import { activateReleaseRetirements } from '../activateReleaseRetirements.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { reservationsV1 } from './reservationsV1.ts';
import { reservationsV2 } from './reservationsV2.ts';
import { system } from './system.ts';

const auditor = {
  actorName: 'auditor',
  actorVersion: 1,
  projection: {},
  modelName: 'reservation',
  id: 'rsv_queries',
};
const release = { serviceName: 'reservations', serviceVersion: 1 };
const repoName = `svr_${getInstanceSystemId()}/reservations/1`;
const queries = makeQueryDbVersion({ models: reservationsV1.models });
const selection = queries.findFirst(reservation, {
  columns: { id: true, expiresAt: true, createdAt: true },
  where: { id: { eq: 'rsv_queries' } },
});
const query = prepareReadQuery(selection).request;
const notes = {
  where: { notes: { id: { eq: 'rnt_rsv_with_note' } } },
  columns: { id: true },
} as const;
const filterRead = prepareReadQuery(
  queries.findMany(reservation, notes),
).request;

let catalog: ReturnType<typeof env.SYSTEM_REPO.getByName>;
let repo: ReturnType<typeof env.SERVICE_VERSION_REPO.getByName>;

beforeEach(async () => {
  await reset();
  catalog = env.SYSTEM_REPO.getByName('system');
  repo = env.SERVICE_VERSION_REPO.getByName(repoName);
  await Effect.runPromise(
    readRpcEnvelope(
      await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
    ),
  );
});

async function openNativeApi() {
  await Effect.runPromise(readRpcEnvelope(await catalog.initialize()));
  return getNativeSystemApi(getInstanceSystemId());
}

const active = async () =>
  Effect.runPromise(
    readRpcEnvelope(await catalog.reconcileReleaseUse(release)),
  );

it('decodes committed Service rows, projected columns and missing results through native queries', async () => {
  const api = await openNativeApi();
  const outcome = await Effect.runPromise(
    api.executeServiceCommand(reservationsV1, {
      contractName: 'createReservation',
      payload: { reservationId: 'rsv_queries', expiresAt: 60_000 },
    }),
  );
  expect(outcome._tag).toBe('Success');
  const stored = await runInDurableObject(repo, ({ db }) =>
    db.select().from(reservation.drizzleSchema).all(),
  );
  expect(stored).toMatchObject([{ id: 'rsv_queries', expiresAt: 60_000 }]);

  const collector = makeTelemetryCollector();
  const row = await Effect.runPromise(
    api
      .executeServiceQuery({ ...release, query: selection })
      .pipe(
        Effect.withSpan('serviceQueries.readReservations'),
        Effect.provide(makeTelemetryLayer(collector)),
      ),
  );
  expect(row).toEqual({
    id: 'rsv_queries',
    expiresAt: 60_000,
    createdAt: new Date(stored[0]!.createdAt),
  });
  expect(collector.flush().links.length).toBeGreaterThan(0);

  const missing = { where: { id: { eq: 'rsv_missing' } } } as const;
  expect(
    await Effect.runPromise(
      api.executeServiceQuery({
        ...release,
        query: queries.findFirst(reservation, missing),
      }),
    ),
  ).toBeUndefined();
});

it.each([
  ['a different model', { modelName: 'reservationNote' }],
  ['a different ID', { id: 'rsv_missing' }],
] as const)('withholds a selected Actor resource for %s', async (_, change) => {
  const api = await openNativeApi();
  const outcome = await Effect.runPromise(
    api.executeServiceCommand(reservationsV1, {
      contractName: 'createReservation',
      payload: { reservationId: 'rsv_queries', expiresAt: 60_000 },
    }),
  );
  expect(outcome._tag).toBe('Success');

  await runInDurableObject(repo, async instance => {
    const selected = await instance.readActorResource(auditor);
    expect(selected.result).toMatchObject({
      _tag: 'Success',
      success: { id: auditor.id, modelName: auditor.modelName },
    });
    const { result } = await instance.readActorResource({
      ...auditor,
      ...change,
    });
    expect(result).toEqual({ _tag: 'Success', success: null });
  });
});

it('reads notes only from the release that created them', async () => {
  const api = await openNativeApi();
  const outcome = await Effect.runPromise(
    api.executeServiceCommand(reservationsV2, {
      contractName: 'createReservation',
      payload: { reservationId: 'rsv_with_note', expiresAt: 120_000 },
    }),
  );
  expect(outcome._tag).toBe('Success');
  expect(Object.keys(filterRead.models).sort()).toEqual([
    'reservation',
    'reservationNote',
  ]);
  const withNotes = queries.findMany(reservation, {
    ...notes,
    with: { notes: { columns: { id: true } } },
  });
  expect(
    await Effect.runPromise(
      api.executeServiceQuery({ ...release, query: withNotes }),
    ),
  ).toEqual([]);
  expect(
    await Effect.runPromise(
      api.executeServiceQuery({
        ...release,
        serviceVersion: 2,
        query: withNotes,
      }),
    ),
  ).toEqual([{ id: 'rsv_with_note', notes: [{ id: 'rnt_rsv_with_note' }] }]);
});

it.each([
  ['Service', { serviceName: 'unknown' }, 'services-not-found'],
  ['version', { serviceVersion: 3 }, 'listed versions-not-found'],
] as const)(
  'refuses an unlisted %s before dispatching the query',
  async (_, change, code) => {
    const api = await openNativeApi();
    using execute = vi.spyOn(
      ServiceVersionRepo.prototype,
      'executeServiceQuery',
    );
    const exit = await Effect.runPromise(
      api
        .executeServiceQuery({ ...release, ...change, query: selection })
        .pipe(Effect.exit),
    );
    expect(exit).toMatchObject({
      _tag: 'Failure',
      cause: { reasons: [{ _tag: 'Fail', error: { code } }] },
    });
    expect(execute).not.toHaveBeenCalled();
  },
);

it.each([
  ['unknown root', { modelName: 'undeclared' }],
  [
    'unknown declaration',
    { models: { ...query.models, undeclared: query.models.reservation! } },
  ],
  ['missing root', { models: {} }],
  [
    'changed root',
    { models: { reservation: { ...query.models.reservation!, version: 2 } } },
  ],
  ['missing filter model', { config: filterRead.config }],
  ['missing included model', { config: { with: { notes: true } } }],
  ['unused model', { models: filterRead.models }],
  [
    'changed filter model',
    {
      ...filterRead,
      models: {
        ...filterRead.models,
        reservationNote: { ...filterRead.models.reservationNote!, version: 2 },
      },
    },
  ],
  ['raw', { config: { raw: 'unsupported' } }],
  ['unknown column', { config: { columns: { secret: true } } }],
  ['unknown relation', { config: { with: { secret: true } } }],
  ['unknown filter', { config: { where: { secret: true } } }],
  ['unsupported operator', { config: { where: { id: { ilike: 'rsv%' } } } }],
] as const)('refuses %s before preparing a Service read', async (_, change) => {
  await runInDurableObject(repo, async instance => {
    using prepare = vi.spyOn(instance.db._.session, 'prepareQuery');
    const { result } = await instance.executeServiceQuery({
      ...query,
      ...change,
    });
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-query-execution-failed' },
    });
    expect(
      prepare.mock.calls.filter(([, , , method]) => method === 'values'),
    ).toEqual([]);
  });
});

it.each([
  { actorName: 'operator', actorVersion: 1 },
  { actorName: 'auditor', actorVersion: 2 },
])(
  'refuses an unknown Service Actor $actorName@$actorVersion before selecting rows',
  async change => {
    using select = vi.spyOn(actorResources, 'readServiceResources');
    const { result } = await repo.readActorResource({ ...auditor, ...change });
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'actor-version-unsupported' },
    });
    expect(select).not.toHaveBeenCalled();
  },
);

const executeQuery = serviceQuery.executeServiceQuery;
const holdQuery =
  (gate: Promise<void>) => (props: Parameters<typeof executeQuery>[0]) =>
    Effect.promise(() => gate).pipe(Effect.andThen(executeQuery(props)));

it('routes a hosted query to the exact Service release without transferring a Repo', async () => {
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
  // 1. Hold both reads inside the same Repo.
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  using queryCalls = vi
    .spyOn(serviceQuery, 'executeServiceQuery')
    .mockImplementationOnce(holdQuery(first.promise))
    .mockImplementationOnce(holdQuery(second.promise));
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
    // 2. Completing one read must leave the other registered.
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
  // 3. Releasing the last read removes the need to inspect this owner.
  using inspectAfterRelease = vi.spyOn(
    ServiceVersionRepo.prototype,
    'inspectPinnedReads',
  );
  expect(await active()).toEqual([]);
  expect(inspectAfterRelease).not.toHaveBeenCalled();
});

it('fences delayed cleanup and keeps an unreachable read owner identifiable', async () => {
  using queryCall = vi
    .spyOn(serviceQuery, 'executeServiceQuery')
    .mockReturnValueOnce(Effect.never);
  // 1. Lose the read owner while it holds an identifiable registration.
  const interrupted = runInDurableObject(repo, instance =>
    instance.executeServiceQuery(query),
  );
  const rejectedRead = expect(interrupted).rejects.toThrow('Interrupted read');
  await expect.poll(() => queryCall.mock.calls.length).toBe(1);
  const [live] = await active();
  if (!live || live.status !== 'active') {
    throw new Error('Expected the running read registration');
  }
  const { reads: _reads, status: _status, ...previous } = live;
  expect(previous).toMatchObject({
    release,
    repoName,
    repoType: 'ServiceVersionRepo',
    durableObjectId: repo.id.toString(),
  });
  const inspect = ServiceVersionRepo.prototype.inspectPinnedReads;
  using inspection = vi
    .spyOn(ServiceVersionRepo.prototype, 'inspectPinnedReads')
    .mockRejectedValueOnce(new Error('Owner offline'));
  expect(await active()).toEqual([{ ...previous, status: 'unreachable' }]);
  await expect(
    runInDurableObject(repo, (_instance, state) =>
      state.abort('Interrupted read'),
    ),
  ).rejects.toThrow('Interrupted read');
  await rejectedRead;

  // 2. Delay the empty inspection reply until a replacement read is active.
  let examined = false;
  const sendReply = Promise.withResolvers<void>();
  inspection.mockImplementationOnce(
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
  queryCall.mockImplementationOnce(holdQuery(complete.promise));
  const read = runInDurableObject(
    env.SERVICE_VERSION_REPO.getByName(repoName),
    instance => instance.executeServiceQuery(query),
  );
  await expect.poll(() => queryCall.mock.calls.length).toBe(2);
  try {
    // 3. Neither stale cleanup nor explicit release can remove the replacement.
    sendReply.resolve();
    expect(await pendingCleanup).toEqual([]);
    expect((await catalog.releaseReleaseUse(previous)).result._tag).toBe(
      'Success',
    );
    expect(await active()).toEqual([
      {
        ...previous,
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
      ...release,
      identity: encodeShape(makeIdentity({ userId: primitives.text() })),
      identityBindings: {},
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
  // 1. Hold the execution permit and queue a read and authorization behind it.
  const first = access.readResource(resource);
  try {
    await expect.poll(() => selection.mock.calls.length).toBe(1);
    const second = access.readResource(resource);
    const session = access.authorize(authorization);
    await expect
      .poll(async () => (await catalog.reconcileReleaseUse(release)).result)
      .toMatchObject({
        _tag: 'Success',
        success: [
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
      });
    expect(selection).toHaveBeenCalledTimes(1);
    // Let the admitted reads finish before exercising withdrawal of the handle.
    finish.resolve();
    expect((await first).result).toEqual({ _tag: 'Success', success: null });
    expect((await second).result).toEqual({ _tag: 'Success', success: null });
    expect(await session).toBeInstanceOf(ServiceSessionApi);
  } finally {
    finish.resolve();
  }
  expect((await activateReleaseRetirements([release]))._tag).toBe('Success');
  await expect
    .poll(async () => (await catalog.retireReleases([release])).result, {
      timeout: 5_000,
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [release] },
    });
  // 3. Both capabilities on the issued handle must now refuse access.
  const retired = {
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  };
  expect((await access.readResource(resource)).result).toMatchObject(retired);
  expect(selection).toHaveBeenCalledTimes(2);
  const refused = await access.authorize(authorization);
  expect(
    (
      await refused.createWebSocketTicket({
        args: [{ serviceVersion: 1 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject(retired);
});
