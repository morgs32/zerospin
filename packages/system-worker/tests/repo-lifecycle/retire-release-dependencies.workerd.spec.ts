import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import { updateAggregateActorRelease } from '@zerospin/core/aggregateActor/updateAggregateActorRelease';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset, runInDurableObject } from 'cloudflare:test';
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
import { reservationsV1 } from '../native-system-api/reservationsV1.ts';

import { accountV1 } from './accountV1.ts';
import { bookingsV1 } from './bookingsV1.ts';
import { bookingsV2 } from './bookingsV2.ts';
import { reportsV1 } from './reportsV1.ts';
import { system } from './system.ts';

const original = makeSystemSpec({ system });
const withBookings = makeSystemSpec({
  system: makeSystem({
    ...system,
    services: { ...system.services, bookings: { releases: { 1: bookingsV1 } } },
  }),
});
const updated = makeSystemSpec({
  system: makeSystem({
    ...system,
    services: {
      ...system.services,
      bookings: { releases: { 1: bookingsV1, 2: bookingsV2 } },
    },
  }),
});
const reservations = { serviceName: 'reservations', serviceVersion: 1 };
const bookings = { serviceName: 'bookings', serviceVersion: 1 };
const dependency = {
  status: 'dependency',
  source: bookings,
  caller: 'book',
  binding: 'extension',
  release: reservations,
  contractName: 'createReservation',
  contractVersion: 1,
};
const blockedByBooking = {
  _tag: 'Success',
  success: { status: 'blocked', release: reservations, blockers: [dependency] },
};

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('observes a new extension committed during Chain inspection and keeps its pin until the caller retires', async () => {
  const catalog = () => exports.SystemRepo.getByName('system');
  const systemId = getInstanceSystemId();
  const pin = {
    systemId,
    release: bookings,
    specHash: withBookings.hash,
    versionId: 'bookings-v1-worker',
  };
  expect(
    (await catalog().registerSystemSpec({ spec: original })).result._tag,
  ).toBe('Success');
  const repoName = `sc_${systemId}/reservations`;
  expect(
    (
      await catalog().registerReleaseUse({
        repoType: 'ServiceChain',
        release: reservations,
        repoName,
        durableObjectId: env.SERVICE_CHAIN.idFromName(repoName).toString(),
        registrationId: crypto.randomUUID(),
      })
    ).result._tag,
  ).toBe('Success');

  let inspectedIdle = false;
  const resume = Promise.withResolvers<void>();
  const inspect = ServiceChain.prototype.inspectReleaseWork;
  vi.spyOn(ServiceChain.prototype, 'inspectReleaseWork').mockImplementationOnce(
    async function (this: ServiceChain, version, registrationId) {
      const result = await inspect.call(this, version, registrationId);
      inspectedIdle =
        result.result._tag === 'Success' &&
        result.result.success.work.length === 0;
      await resume.promise;
      return result;
    },
  );
  const retirement = catalog().retireRelease(reservations);
  try {
    await expect.poll(() => inspectedIdle).toBe(true);
    expect(
      (
        await catalog().registerSystemSpec({
          spec: withBookings,
          ownerReleases: [pin],
        })
      ).result._tag,
    ).toBe('Success');
  } finally {
    resume.resolve();
  }
  expect((await retirement).result).toEqual(blockedByBooking);

  expect(
    (await catalog().registerSystemSpec({ spec: updated })).result._tag,
  ).toBe('Success');
  expect((await catalog().retireRelease(reservations)).result).toEqual(
    blockedByBooking,
  );
  // Even selecting a snapshot which omits Bookings keeps its accepted release executable.
  expect(
    (await catalog().registerSystemSpec({ spec: original })).result._tag,
  ).toBe('Success');
  expect((await catalog().retireRelease(reservations)).result).toEqual(
    blockedByBooking,
  );
  expect((await catalog().retireRelease(bookings)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release: bookings },
  });
  expect((await catalog().retireRelease(reservations)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release: reservations },
  });
  expect((await catalog().preflightDeployment(updated)).result).toMatchObject({
    _tag: 'Success',
    success: { acceptedOwnerReleases: [pin] },
  });
});

it('keeps the Bookings v1 command pin when the catalog first accepts Reservations v2', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const initialWithBookings = makeSystemSpec({
    system: makeSystem({
      ...system,
      services: {
        ...system.services,
        reservations: {
          releases: { 1: system.services.reservations.releases[1] },
        },
        bookings: { releases: { 1: bookingsV1 } },
      },
    }),
  });
  const reservationsV2 = { serviceName: 'reservations', serviceVersion: 2 };
  expect(
    (await catalog.registerSystemSpec({ spec: initialWithBookings })).result
      ._tag,
  ).toBe('Success');
  expect((await catalog.getAcceptedSystemSpec(reservationsV2)).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect((await catalog.retireRelease(reservations)).result).toEqual(
    blockedByBooking,
  );

  expect(
    (await catalog.registerSystemSpec({ spec: withBookings })).result._tag,
  ).toBe('Success');
  expect(
    (await catalog.getAcceptedSystemSpec(reservationsV2)).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { hash: withBookings.hash },
  });
  expect((await catalog.retireRelease(reservations)).result).toEqual(
    blockedByBooking,
  );
});

it('rejects an extension whose destination retires between deployment preflight and catalog acceptance', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: original })).result._tag,
  ).toBe('Success');
  expect((await catalog.preflightDeployment(withBookings)).result._tag).toBe(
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
    (await catalog.registerSystemSpec({ spec: withBookings })).result,
  ).toMatchObject(rejection);
  expect(
    (await catalog.preflightDeployment(withBookings)).result,
  ).toMatchObject(rejection);
  expect(await catalog.hasAcceptedSystemSpec(withBookings.hash)).toBe(false);
  expect((await catalog.getAcceptedSystemSpec()).result).toMatchObject({
    _tag: 'Success',
    success: { hash: original.hash },
  });
});

it('keeps a pending hosted cutover’s dependencies executable and rejects a retired dependency before cutover', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: original })).result._tag,
  ).toBe('Success');
  const modules = getHostedReleases(withBookings).map(release => ({
    release,
    buildSha256: 'a'.repeat(64),
  }));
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
    const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
    const candidate = { spec: withBookings, modules };
    expect(
      await execute({ ...attempt, action: 'begin', ...candidate }),
    ).toEqual({ status: 'ready' });
    expect((await instance.retireRelease(reservations)).result).toEqual(
      blockedByBooking,
    );
    const writeId = crypto.randomUUID();
    await execute({
      ...attempt,
      action: 'claimWrite',
      writeId,
      revision: null,
      release: bookings,
    });
    await execute({ ...attempt, action: 'rejectWrite', writeId });
    await execute({ ...attempt, action: 'abort', pins: [] });
    expect((await instance.retireRelease(reservations)).result).toMatchObject({
      success: { status: 'retired' },
    });
    const retry = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
    const before = await execute({ action: 'read' });
    const failure = await execute({
      ...retry,
      action: 'inspect',
      ...candidate,
    });
    expect(failure).toMatchObject({
      status: 'complete',
      outcome: 'failed',
      reason: expect.stringMatching(/requires retired Service reservations@1/),
    });
    expect(await execute({ ...retry, action: 'receipt' })).toEqual(failure);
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

it('keeps an idle sessionAccess provider pinned until the older caller retires', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const reader = updateAggregateActorRelease(viewerV1, {
    version: 2,
    sessionAccess: {
      aggregateApis: { membership: accountV1 },
      check: Effect.fn(function* (props) {
        const {
          userId,
          aggregateApis: { membership },
        } = props;
        const { count } = yield* membership(userId).countReservations('all');
        if (!count) return yield* new SessionAccessDenied();
      }),
    },
  });
  const inboxV1 = makeAggregateRelease(
    { name: 'inbox' },
    {
      version: 1,
      actors: { viewer: reader },
    },
  );
  const local = updateAggregateActorRelease(reader, {
    version: 3,
    sessionAccess: { check: () => Effect.void },
  });
  const inboxV2 = makeAggregateRelease(
    { name: 'inbox' },
    {
      version: 2,
      branchFrom: inboxV1,
      actors: { viewer: local },
    },
  );
  const initial = makeSystemSpec({
    system: makeSystem({
      name: system.name,
      aggregates: {
        account: { releases: { 1: accountV1 } },
        inbox: { releases: { 1: inboxV1 } },
      },
    }),
  });
  const newer = makeSystemSpec({
    system: makeSystem({
      name: system.name,
      aggregates: {
        account: { releases: { 1: accountV1 } },
        inbox: { releases: { 1: inboxV1, 2: inboxV2 } },
      },
    }),
  });
  const source = { aggregateName: 'inbox', aggregateVersion: 1 };
  const provider = { aggregateName: 'account', aggregateVersion: 1 };
  for (const spec of [initial, newer]) {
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
        caller: 'viewer.sessionAccess.membership',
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

// Use owner declarations with no cross-release dependencies in either family.
const dispatcher = original.services.dispatcher!;
const account = original.aggregates.account!;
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
    const prepared = await runInDurableObject(catalog, (repo, state) =>
      Effect.runPromise(
        prepareSystemSpecRegistration(repo.db, state.storage.kv, {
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
    const code = await runInDurableObject(catalog, async (repo, state) => {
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
        ...attempt,
        ...candidate,
      });
      expect(inspection).toMatchObject({
        outcome: 'failed',
        reason: expect.stringContaining('dispatcher'),
      });
      expect(await execute({ action: 'receipt', ...attempt })).toEqual(
        inspection,
      );
      expect(await execute({ action: 'acknowledge', ...attempt })).toEqual(
        inspection,
      );
      expect(await execute({ action: 'read' })).toEqual(before);

      const pending = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
      expect(
        await execute({
          action: 'begin',
          ...pending,
          spec: empty,
          modules: [],
        }),
      ).toEqual({ status: 'ready' });
      await expect(
        execute({ action: 'begin', recover: true, ...pending, ...candidate }),
      ).rejects.toThrow('hosted-deployment-conflict');
      expect(await execute({ action: 'resume', ...pending })).toMatchObject({
        status: 'pending',
        intent: { spec: empty },
      });
      const error = await Effect.runPromise(
        Effect.flip(registerSystemSpecTx(repo.db, state.storage.kv, prepared)),
      );
      return error.code;
    });
    expect(code).toBe('system-spec-version-mismatch');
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
