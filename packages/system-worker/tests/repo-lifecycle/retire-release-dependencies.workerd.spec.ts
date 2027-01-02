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
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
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
import {
  activateReleaseRetirements,
  makeRetirementSpec,
} from '../activateReleaseRetirements.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { organizationV1 } from '../native-system-api/organizationV1.ts';
import { reservationsV1 } from '../native-system-api/reservationsV1.ts';
import { system as directory } from '../team-chatroom-http/directory-recovery/system.ts';
import {
  chatroom,
  system as withoutSearch,
} from '../team-chatroom-http/system.ts';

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
  _tag: 'Failure',
  failure: { code: 'system-spec-invalid', extra: { blockers: [dependency] } },
};

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('allows Search to retire while its exact Team publisher remains executable', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const search = { serviceName: 'search', serviceVersion: 1 };
  const team = { aggregateName: 'team', aggregateVersion: 2 };
  for (const system of [chatroom, directory, withoutSearch]) {
    const spec = makeSystemSpec({ system });
    expect((await catalog.registerSystemSpec({ spec })).result).toMatchObject({
      _tag: 'Success',
    });
  }
  expect(await activateReleaseRetirements([team])).toMatchObject({
    _tag: 'Failure',
    failure: {
      code: 'system-spec-invalid',
      extra: {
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
    },
  });
  expect(
    await activateReleaseRetirements([search], () => {
      const directorySpec = makeSystemSpec({ system: directory });
      return {
        ...directorySpec,
        services: { search: directorySpec.services.search! },
      };
    }),
  ).toMatchObject({ _tag: 'Success' });
  await expect
    .poll(async () => (await catalog.retireReleases([search])).result, {
      timeout: 5_000,
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [search] },
    });
  expect((await catalog.getExecutableOwnerSpec(team)).result).toMatchObject({
    _tag: 'Success',
    success: { hash: expect.any(String) },
  });
});

it('rejects a new extension while the retiring release awaits Chain inspection', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const systemId = getInstanceSystemId();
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
  expect((await activateReleaseRetirements([reservations]))._tag).toBe(
    'Success',
  );
  const status = async () =>
    (await catalog.retireReleases([reservations])).result;
  try {
    await expect
      .poll(
        async () => {
          await runDurableObjectAlarm(catalog);
          return inspected?.result;
        },
        { timeout: 10_000 },
      )
      .toMatchObject({
        _tag: 'Success',
        success: { work: [] },
      });
    expect(await status()).toEqual({
      _tag: 'Success',
      success: { status: 'retiring', releases: [reservations] },
    });
    expect(
      (
        await catalog.registerSystemSpec({
          spec: makeRetirementSpec(withEvents, [reservations]),
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'owner-release-retired', extra: dependency },
    });
  } finally {
    resume.resolve();
  }
  await evictDurableObject(catalog);
  await expect.poll(status, { timeout: 5_000 }).toEqual({
    _tag: 'Success',
    success: { status: 'retired', releases: [reservations] },
  });
}, 20_000);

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
  expect(
    await activateReleaseRetirements([reservations], () => withEvents),
  ).toMatchObject(blockedByApproval);

  expect(
    (await catalog.registerSystemSpec({ spec: updated })).result._tag,
  ).toBe('Success');
  expect(
    (await catalog.getAcceptedSystemSpec(reservationsV2Release)).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { hash: updated.hash },
  });
  expect(
    await activateReleaseRetirements([reservations], () => withEvents),
  ).toMatchObject(blockedByApproval);

  // The later catalog omits both Services, including their V1 releases.
  const omitted = makeSystemSpec({
    system: makeSystem({ name: system.name, aggregates: {} }),
  });
  expect(
    (await catalog.registerSystemSpec({ spec: omitted })).result._tag,
  ).toBe('Success');
  expect(
    await activateReleaseRetirements([reservations], () => withEvents),
  ).toMatchObject(blockedByApproval);
});

it('rejects an extension whose destination retires between deployment preflight and catalog acceptance', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: original })).result._tag,
  ).toBe('Success');
  expect((await catalog.preflightDeployment(withEvents)).result._tag).toBe(
    'Success',
  );
  expect((await activateReleaseRetirements([reservations]))._tag).toBe(
    'Success',
  );
  await expect
    .poll(async () => (await catalog.retireReleases([reservations])).result, {
      timeout: 5_000,
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [reservations] },
    });
  const rejection = {
    _tag: 'Failure',
    failure: { code: 'owner-release-retired', extra: dependency },
  };
  const conflicting = makeRetirementSpec(withEvents, [reservations]);
  expect(
    (await catalog.registerSystemSpec({ spec: conflicting })).result,
  ).toMatchObject(rejection);
  expect((await catalog.preflightDeployment(conflicting)).result).toMatchObject(
    rejection,
  );
  expect(await catalog.hasAcceptedSystemSpec(withEvents.hash)).toBe(false);
  expect((await catalog.getAcceptedSystemSpec()).result).toMatchObject({
    _tag: 'Success',
    success: { hash: makeRetirementSpec(original, [reservations]).hash },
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
    const marked = makeRetirementSpec(original, [reservations]);
    const retirementCandidate = { spec: marked, modules: installed };
    expect(
      await execute({ action: 'inspect', ...retirementCandidate }),
    ).toMatchObject({
      status: 'incompatible',
      reason: expect.stringContaining(
        'events@1 requires Service reservations@1',
      ),
    });
    await execute({
      ...attempt,
      action: 'fail',
      reason: 'Provider rejected the upload.',
    });
    // 3. Retirement makes a retry incompatible at read-only inspection.
    const retirement = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
    expect(
      await execute({
        action: 'begin',
        ...retirement,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
        ...retirementCandidate,
      }),
    ).toEqual({ status: 'ready' });
    expect(
      await execute({ action: 'commit', ...retirement, pins }),
    ).toMatchObject({
      outcome: 'activated',
      servingOrder: 3,
    });
    expect(
      (await instance.retireReleases([reservations])).result,
    ).toMatchObject({
      success: { status: 'retiring', releases: [reservations] },
    });
    const retry = { attemptId: crypto.randomUUID(), acceptanceOrder: 4 };
    const before = await execute({ action: 'read' });
    const failure = await execute({
      action: 'inspect',
      ...candidate,
      spec: makeRetirementSpec(withEvents, [reservations]),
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
  expect(await activateReleaseRetirements([reservations])).toMatchObject({
    _tag: 'Failure',
    failure: {
      code: 'system-spec-invalid',
      extra: {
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
    },
  });
  const releases = [caller, reservations];
  expect((await activateReleaseRetirements(releases))._tag).toBe('Success');
  await expect
    .poll(async () => (await catalog.retireReleases(releases)).result, {
      timeout: 5_000,
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases },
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
  expect(await activateReleaseRetirements([provider])).toMatchObject({
    _tag: 'Failure',
    failure: {
      code: 'system-spec-invalid',
      extra: {
        blockers: ['accountSummary', 'countReservations'].map(method => ({
          status: 'dependency',
          source,
          caller: 'viewer.authorize.membership',
          binding: 'read',
          release: provider,
          method,
        })),
      },
    },
  });
  const releases = [provider, source];
  expect((await activateReleaseRetirements(releases))._tag).toBe('Success');
  await expect
    .poll(async () => (await catalog.retireReleases(releases)).result, {
      timeout: 5_000,
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases },
    });
});

function spec(
  aggregates: ISystemSpec['aggregates'],
  services: ISystemSpec['services'],
) {
  const body = {
    systemName: 'shop',
    aggregates,
    services,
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
    expect((await activateReleaseRetirements([release]))._tag).toBe('Success');
    await expect
      .poll(async () => (await catalog.retireReleases([release])).result, {
        timeout: 5_000,
      })
      .toEqual({
        _tag: 'Success',
        success: { status: 'retired', releases: [release] },
      });
    expect(
      (await catalog.registerSystemSpec({ spec: empty })).result._tag,
    ).toBe('Success');
    // Prune the snapshot which first declared the name while the empty snapshot serves.
    await runInDurableObject(catalog, repo => {
      const snapshots = systemRepoDbConfig.schema.acceptedSystemSpecs;
      for (const hash of [
        reserved.hash,
        makeRetirementSpec(reserved, [release]).hash,
      ]) {
        repo.db.delete(snapshots).where(eq(snapshots.hash, hash)).run();
      }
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
