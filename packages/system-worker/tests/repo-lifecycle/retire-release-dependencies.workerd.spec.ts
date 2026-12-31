import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { ensureZerospinError } from '@zerospin/error';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

import { getHostedReleases } from '../../src/hostedBundleManifest.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import {
  decodeHostedDeployment,
  hostedDeployment,
} from '../../src/SystemRepo/hostedDeployment/hostedDeployment.ts';
import {
  prepareSystemSpecRegistration,
  registerSystemSpecTx,
} from '../../src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts';
import { systemRepoDbConfig } from '../../src/SystemRepo/systemRepoDbConfig.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { organizationV1 } from '../native-system-api/organizationV1.ts';
import { reservationsV1 } from '../native-system-api/reservationsV1.ts';
import { system as directory } from '../team-chatroom-http/directory-recovery/system.ts';
import { system as chatroom } from '../team-chatroom-http/system.ts';

import { accountV1 } from './accountV1.ts';
import { eventsV1 } from './eventsV1.ts';
import { eventsV2 } from './eventsV2.ts';
import { reportsV1 } from './reportsV1.ts';
import { system } from './system.ts';

const original = makeSystemSpec({ system });
const withEvents = makeSystemSpec({
  system: makeSystem({
    ...system,
    services: { ...system.services, events: { releases: { 1: eventsV1 } } },
  }),
});
const updated = makeSystemSpec({
  system: makeSystem({
    ...system,
    services: {
      ...system.services,
      events: { releases: { 1: eventsV1, 2: eventsV2 } },
    },
  }),
});
const reservations = { serviceName: 'reservations', serviceVersion: 1 };
const reservationsV2Release = {
  serviceName: 'reservations',
  serviceVersion: 2,
};
const eventsV1Release = { serviceName: 'events', serviceVersion: 1 };
const dependency = {
  status: 'dependency',
  source: eventsV1Release,
  caller: 'approveEvent',
  binding: 'extension',
  release: reservations,
  contractName: 'createReservation',
  contractVersion: 1,
};
const blockedByApproval = {
  _tag: 'Success',
  success: { status: 'blocked', release: reservations, blockers: [dependency] },
};

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('enrolls a new Team once for each executable Service even when the catalog omits Search', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const aggregate = { aggregateName: 'team', aggregateId: 'new-team' };
  const binding = {
    systemId: getInstanceSystemId(),
    ...aggregate,
    aggregateVersion: 2,
    serviceVersion: 1,
    actorName: 'invitationPublisher',
    actorVersion: 1,
    namespace: 'invitationPublisher',
  };
  await runInDurableObject(catalog, async (repo, { storage }) => {
    // Inspect the durable work before the registration alarm can deliver it.
    const setAlarm = storage.setAlarm.bind(storage);
    vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
      setAlarm(Date.UTC(2100, 0)),
    );
    for (const system of [directory, chatroom]) {
      const spec = makeSystemSpec({ system });
      expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
        'Success',
      );
    }
    expect((await repo.registerAggregate(aggregate)).result._tag).toBe(
      'Success',
    );
    const pending = storage.kv.list({
      prefix: 'pending-selection-enrollment/',
    });
    expect(Array.from(pending, ([, value]) => value)).toEqual([
      { ...binding, serviceName: 'search' },
      { ...binding, serviceName: 'users' },
    ]);
  });
});

it('allows Search to retire while its exact Team publisher remains executable', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const search = { serviceName: 'search', serviceVersion: 1 };
  const team = { aggregateName: 'team', aggregateVersion: 2 };
  for (const system of [chatroom, directory, chatroom]) {
    const spec = makeSystemSpec({ system });
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
  }
  expect((await catalog.retireRelease(team)).result).toMatchObject({
    _tag: 'Success',
    success: {
      status: 'blocked',
      release: team,
      blockers: expect.arrayContaining([
        {
          status: 'dependency',
          source: search,
          caller: 'invitationPublisher',
          binding: 'subscription',
          release: team,
        },
      ]),
    },
  });
  expect((await catalog.retireRelease(search)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release: search },
  });
  expect((await catalog.getExecutableOwnerSpec(team)).result).toMatchObject({
    _tag: 'Success',
    success: { hash: expect.any(String) },
  });
});

it('observes a new extension committed during Chain inspection and keeps its pin until the caller retires', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const systemId = getInstanceSystemId();
  const pin = {
    systemId,
    release: eventsV1Release,
    specHash: withEvents.hash,
    versionId: 'events-v1-worker',
  };
  expect(
    (await catalog.registerSystemSpec({ spec: original })).result._tag,
  ).toBe('Success');
  const repoName = `sc_${systemId}/reservations`;
  expect(
    (
      await catalog.registerReleaseUse({
        repoType: 'ServiceChain',
        release: reservations,
        repoName,
        durableObjectId: env.SERVICE_CHAIN.idFromName(repoName).toString(),
        registrationId: crypto.randomUUID(),
      })
    ).result._tag,
  ).toBe('Success');

  const inspect = ServiceChain.prototype.inspectReleaseWork;
  let inspected: Awaited<ReturnType<typeof inspect>> | undefined;
  const resume = Promise.withResolvers<void>();
  vi.spyOn(ServiceChain.prototype, 'inspectReleaseWork').mockImplementationOnce(
    async function (this: ServiceChain, version, registrationId) {
      const result = await inspect.call(this, version, registrationId);
      inspected = result;
      await resume.promise;
      return result;
    },
  );
  const retirement = catalog.retireRelease(reservations);
  try {
    await expect
      .poll(() => inspected?.result)
      .toMatchObject({
        _tag: 'Success',
        success: { work: [] },
      });
    expect(
      (
        await catalog.registerSystemSpec({
          spec: withEvents,
          ownerReleases: [pin],
        })
      ).result._tag,
    ).toBe('Success');
  } finally {
    resume.resolve();
  }
  expect((await retirement).result).toEqual(blockedByApproval);

  await evictDurableObject(catalog);
  // Neither upgrading nor omitting Events retires its older accepted release.
  for (const spec of [updated, original]) {
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect((await catalog.retireRelease(reservations)).result).toEqual(
      blockedByApproval,
    );
  }
  for (const release of [eventsV1Release, reservations]) {
    expect((await catalog.retireRelease(release)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release },
    });
  }
  expect((await catalog.retireRelease(reservationsV2Release)).result).toEqual({
    _tag: 'Success',
    success: {
      status: 'blocked',
      release: reservationsV2Release,
      blockers: [
        {
          ...dependency,
          source: { serviceName: 'events', serviceVersion: 2 },
          release: reservationsV2Release,
        },
      ],
    },
  });
  expect((await catalog.preflightDeployment(updated)).result).toMatchObject({
    _tag: 'Success',
    success: { acceptedOwnerReleases: [pin] },
  });
});

it('keeps the Events v1 extension pin when the catalog first accepts Reservations v2', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const body = structuredClone(withEvents);
  Reflect.deleteProperty(body.services.reservations!.releases, 2);
  const initialWithEvents = { ...body, hash: hashSystemSpec(body) };
  expect(
    (await catalog.registerSystemSpec({ spec: initialWithEvents })).result._tag,
  ).toBe('Success');
  expect(
    (await catalog.getAcceptedSystemSpec(reservationsV2Release)).result,
  ).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect((await catalog.retireRelease(reservations)).result).toEqual(
    blockedByApproval,
  );

  expect(
    (await catalog.registerSystemSpec({ spec: withEvents })).result._tag,
  ).toBe('Success');
  expect(
    (await catalog.getAcceptedSystemSpec(reservationsV2Release)).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { hash: withEvents.hash },
  });
  expect((await catalog.retireRelease(reservations)).result).toEqual(
    blockedByApproval,
  );

  // The later catalog omits both Services, including their V1 releases.
  const omitted = makeSystemSpec({
    system: makeSystem({ name: system.name, aggregates: {} }),
  });
  expect(
    (await catalog.registerSystemSpec({ spec: omitted })).result._tag,
  ).toBe('Success');
  expect((await catalog.retireRelease(reservations)).result).toEqual(
    blockedByApproval,
  );
});

it('rejects an extension whose destination retires between deployment preflight and catalog acceptance', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: original })).result._tag,
  ).toBe('Success');
  expect((await catalog.preflightDeployment(withEvents)).result._tag).toBe(
    'Success',
  );
  expect((await catalog.retireRelease(reservations)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release: reservations },
  });
  const rejection = {
    _tag: 'Failure',
    failure: { code: 'owner-release-retired', extra: dependency },
  };
  expect(
    (await catalog.registerSystemSpec({ spec: withEvents })).result,
  ).toMatchObject(rejection);
  expect((await catalog.preflightDeployment(withEvents)).result).toMatchObject(
    rejection,
  );
  expect(await catalog.hasAcceptedSystemSpec(withEvents.hash)).toBe(false);
  expect((await catalog.getAcceptedSystemSpec()).result).toMatchObject({
    _tag: 'Success',
    success: { hash: original.hash },
  });
});

/**
 * 1. Activate a hosted baseline with an exact pin for every Worker.
 * 2. Keep the dependency executable during preparation, then fail the upload.
 * 3. Retire the dependency and reject a new inspection without writing a receipt.
 */
it('keeps pending hosted dependencies executable and rejects a retired dependency before acceptance', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const modules = getHostedReleases(withEvents).map(release => ({
    release,
    buildSha256: 'a'.repeat(64),
  }));
  await catalog.awaitStartup();
  await runInDurableObject(catalog, async (instance, state) => {
    const execute = (input: unknown) =>
      hostedDeployment({
        command: decodeHostedDeployment(input),
        db: instance.db,
        kv: state.storage.kv,
        systemId: getInstanceSystemId(),
        commitWithRecovery: async persist => persist(),
        awaitReadiness: async () => [],
      });
    // 1. Exercise the same catalog and pin transaction as a hosted deployment.
    const baseline = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
    const installed = getHostedReleases(original).map(release => ({
      release,
      buildSha256: 'a'.repeat(64),
    }));
    expect(
      await execute({
        action: 'begin',
        ...baseline,
        expectedServingOrder: 0,
        expectedCatalogOrder: 0,
        spec: original,
        modules: installed,
      }),
    ).toEqual({ status: 'ready' });
    const pins = installed.map((module, index) => ({
      ...module,
      installationId: crypto.randomUUID(),
      versionId: 'worker-' + index,
      namespaceIds: { Repo: 'namespace-' + index },
    }));
    expect(
      await execute({ action: 'commit', ...baseline, pins }),
    ).toMatchObject({
      outcome: 'activated',
      servingOrder: 1,
    });

    // 2. An unfinished addition protects its dependency until the upload fails.
    const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
    const candidate = { spec: withEvents, modules };
    expect(
      await execute({
        ...attempt,
        action: 'begin',
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
        ...candidate,
      }),
    ).toEqual({ status: 'ready' });
    expect((await instance.retireRelease(reservations)).result).toEqual(
      blockedByApproval,
    );
    await execute({
      ...attempt,
      action: 'fail',
      reason: 'Provider rejected the upload.',
    });
    // 3. Retirement makes a retry incompatible at read-only inspection.
    expect((await instance.retireRelease(reservations)).result).toMatchObject({
      success: { status: 'retired' },
    });
    const retry = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
    const before = await execute({ action: 'read' });
    const failure = await execute({
      action: 'inspect',
      ...candidate,
    });
    expect(failure).toMatchObject({
      status: 'incompatible',
      reason: expect.stringMatching(/requires retired Service reservations@1/),
    });
    expect(await execute({ ...retry, action: 'receipt' })).toEqual({
      status: 'pending',
    });
    expect(await execute({ action: 'read' })).toEqual(before);
  });
});

it('identifies both the external contract and the exact Service API method it reads', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  // Reservations reads Account; Reports alone can call into Reservations.
  const spec = makeSystemSpec({
    system: makeSystem({
      name: system.name,
      aggregates: {
        account: { releases: { 1: accountV1 } },
        reports: { releases: { 1: reportsV1 } },
        organization: { releases: { 1: organizationV1 } },
      },
      services: { reservations: { releases: { 1: reservationsV1 } } },
    }),
  });
  const caller = { aggregateName: 'reports', aggregateVersion: 1 };
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  expect((await catalog.retireRelease(reservations)).result).toEqual({
    _tag: 'Success',
    success: {
      status: 'blocked',
      release: reservations,
      blockers: [
        {
          status: 'dependency',
          source: caller,
          caller: 'countReservations',
          binding: 'read',
          release: reservations,
          method: 'countReservations',
        },
      ],
    },
  });
  expect((await catalog.retireRelease(caller)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release: caller },
  });
  expect((await catalog.retireRelease(reservations)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release: reservations },
  });
});

it('keeps an idle authorize provider pinned until the older caller retires', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const reader = makeActor({
    definition: defineAggregateActor({ name: 'viewer' }),
    version: 2,
    db: viewerV1.db,
    authentication: viewerV1.authentication,
    selections: {},
    contracts: {},
    aggregateApis: { membership: accountV1 },
    authorize: props =>
      Effect.gen(function* () {
        const {
          identity: { userId },
          aggregateApis: { membership },
        } = props;
        const result = yield* membership(userId).countReservations('all');
        if (result._tag === 'Failure') {
          return yield* ensureZerospinError({
            code: 'aggregate-api-read-failed',
            error: result.failure,
          });
        }
        if (!result.success.count) return yield* new ActorAccessDenied();
      }),
  });
  const inboxV1 = makeAggregate({
    definition: { name: 'inbox' },
    version: 1,
    actors: { viewer: reader },
  });
  const local = upgradeActor({
    from: reader,
    version: 3,
    authorize: () => Effect.void,
  });
  const inboxV2 = upgradeAggregate({
    version: 2,
    branchFrom: inboxV1,
    actors: { viewer: local },
  });
  const account = { releases: { 1: accountV1 } };
  const source = { aggregateName: 'inbox', aggregateVersion: 1 };
  const provider = { aggregateName: 'account', aggregateVersion: 1 };
  for (const releases of [{ 1: inboxV1 }, { 1: inboxV1, 2: inboxV2 }]) {
    const spec = makeSystemSpec({
      system: makeSystem({
        name: system.name,
        aggregates: { account, inbox: { releases } },
      }),
    });
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
  }
  expect((await catalog.retireRelease(provider)).result).toMatchObject({
    _tag: 'Success',
    success: {
      status: 'blocked',
      blockers: ['accountSummary', 'countReservations'].map(method => ({
        status: 'dependency',
        source,
        caller: 'viewer.authorize.membership',
        binding: 'read',
        release: provider,
        method,
      })),
    },
  });
  for (const release of [source, provider]) {
    expect((await catalog.retireRelease(release)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release },
    });
  }
});

function spec(
  aggregates: ISystemSpec['aggregates'],
  services: ISystemSpec['services'],
) {
  const body = {
    systemName: 'shop',
    aggregates,
    services,
    aggregateAgents: {},
    serviceAgents: {},
  };
  return { ...body, hash: hashSystemSpec(body) };
}

// Only declarations without selection bindings can stand in for either family.
function unboundRelease(
  owner: ISystemSpec['aggregates'][string] | ISystemSpec['services'][string],
) {
  const { subscriptions, ...release } = owner.releases[1]!;
  if (subscriptions) {
    throw new Error('Expected a release without subscriptions');
  }
  return { ...owner, releases: { 1: release } };
}

const dispatcher = unboundRelease(original.services.dispatcher!);
const account = unboundRelease(original.aggregates.account!);
const empty = spec({}, {});

it.each([
  {
    reserved: spec({ dispatcher }, {}),
    release: { aggregateName: 'dispatcher', aggregateVersion: 1 },
    conflict: spec({}, { account, dispatcher }),
    available: spec({ account }, {}),
  },
  {
    reserved: spec({}, { dispatcher }),
    release: { serviceName: 'dispatcher', serviceVersion: 1 },
    conflict: spec({ account, dispatcher }, {}),
    available: spec({}, { account }),
  },
])(
  'keeps a name reserved after retirement and catalog pruning ($release)',
  async ({ reserved, release, conflict, available }) => {
    const catalog = exports.SystemRepo.getByName('system');
    await catalog.awaitStartup();
    const prepared = await runInDurableObject(catalog, (repo, state) =>
      Effect.runPromise(
        prepareSystemSpecRegistration({
          db: repo.db,
          kv: state.storage.kv,
          systemId: repo.key.systemId,
          spec: conflict,
          ownerReleases: [],
        }),
      ),
    );
    if (prepared === null) throw new Error('Expected a fresh candidate');

    expect(
      (await catalog.registerSystemSpec({ spec: reserved })).result._tag,
    ).toBe('Success');
    expect((await catalog.retireRelease(release)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release },
    });
    expect(
      (await catalog.registerSystemSpec({ spec: empty })).result._tag,
    ).toBe('Success');
    // Prune the snapshot which first declared the name while the empty snapshot serves.
    await runInDurableObject(catalog, repo => {
      const snapshots = systemRepoDbConfig.schema.acceptedSystemSpecs;
      repo.db.delete(snapshots).where(eq(snapshots.hash, reserved.hash)).run();
    });
    const rejection = {
      _tag: 'Failure',
      failure: {
        code: 'system-spec-version-mismatch',
        message: expect.stringContaining('dispatcher'),
      },
    };
    const readKv = () =>
      runInDurableObject(catalog, (_repo, state) =>
        Array.from(state.storage.kv.list()),
      );
    const beforePreflight = await readKv();
    expect((await catalog.preflightDeployment(conflict)).result).toMatchObject(
      rejection,
    );
    expect(await readKv()).toEqual(beforePreflight);
    expect(
      (await catalog.registerSystemSpec({ spec: conflict })).result,
    ).toMatchObject(rejection);
    // The prepared registration predates the first acceptance. Its transaction must reread the reservation.
    await runInDurableObject(catalog, async (repo, state) => {
      const kv = state.storage.kv;
      const execute = (input: unknown) =>
        hostedDeployment({
          command: decodeHostedDeployment(input),
          kv,
          db: repo.db,
          systemId: getInstanceSystemId(),
          commitWithRecovery: async () => {
            throw new Error('Unexpected recovery alarm');
          },
          awaitReadiness: async () => [],
        });
      const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
      const candidate = {
        spec: conflict,
        modules: getHostedReleases(conflict).map(release => ({
          release,
          buildSha256: 'a'.repeat(64),
        })),
      };
      const before = await execute({ action: 'read' });
      const inspection = await execute({
        action: 'inspect',
        ...candidate,
      });
      expect(inspection).toMatchObject({
        status: 'incompatible',
        reason: expect.stringContaining('dispatcher'),
      });
      expect(await execute({ action: 'receipt', ...attempt })).toEqual({
        status: 'pending',
      });
      expect(await execute({ action: 'read' })).toEqual(before);

      const pending = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
      expect(
        await execute({
          action: 'begin',
          expectedServingOrder: 0,
          expectedCatalogOrder: 0,
          ...pending,
          spec: empty,
          modules: [],
        }),
      ).toEqual({ status: 'ready' });
      await expect(
        execute({
          action: 'begin',
          expectedServingOrder: 0,
          expectedCatalogOrder: 0,
          ...pending,
          ...candidate,
        }),
      ).rejects.toThrow('hosted-deployment-conflict');
      expect(await execute({ action: 'receipt', ...pending })).toMatchObject({
        status: 'pending',
      });
      const error = await Effect.runPromise(
        Effect.flip(registerSystemSpecTx(repo.db, state.storage.kv, prepared)),
      );
      expect(error.code).toBe('system-spec-version-mismatch');
    });
    expect((await catalog.getAcceptedSystemSpec()).result).toMatchObject({
      _tag: 'Success',
      success: { hash: empty.hash },
    });
    expect(await catalog.hasAcceptedSystemSpec(conflict.hash)).toBe(false);
    expect(
      (await catalog.registerSystemSpec({ spec: available })).result._tag,
    ).toBe('Success');
  },
);
