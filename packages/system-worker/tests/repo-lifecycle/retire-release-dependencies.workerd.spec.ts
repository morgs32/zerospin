import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, expect, it, vi } from 'vitest';

import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';
import { accountV1 } from '../native-system-api/accountV1.ts';
import { reservationsV1 } from '../native-system-api/reservationsV1.ts';

import { system } from './system.ts';

const bookingService = defineService({ name: 'bookings' });
const book = makeServiceContractRelease(defineServiceContract('book'), {
  version: 1,
  payload: createReservationV1.payload,
});
function bookingExtension(reservationVersion: 1 | 2) {
  return makeServiceContractExtension(book, {
    models: {},
    operations: {
      reserve: makeCommandOperation({
        destination: {
          service: reservationService,
          version: reservationVersion,
        },
        contract: createReservationV1,
      }),
    },
    program: ({ operations, payload }) => operations.reserve({ payload }),
  });
}
const bookingsV1 = makeServiceRelease(bookingService, {
  version: 1,
  models: {},
  system: { book },
  extensions: { book: bookingExtension(1) },
});
const bookingsV2 = makeServiceRelease(bookingService, {
  version: 2,
  rebuildFrom: bookingsV1,
  models: {},
  system: { book },
  extensions: { book: bookingExtension(2) },
});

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

it('identifies both the external contract and the exact Service API method it reads', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  // Reservations reads Account; Reports alone can call into Reservations.
  const accounts = makeAggregateRelease(accountV1.definition, {
    version: 1,
    models: accountV1.models,
    actors: {},
    api: accountV1.api,
  });
  const reports = makeAggregateRelease(
    { name: 'reports' },
    {
      version: 1,
      models: {},
      actors: {},
      system: { requestCount: accountV1.system.requestCount },
      external: accountV1.external,
      contracts: { completeCount: accountV1.contracts.completeCount },
    },
  );
  const spec = makeSystemSpec({
    system: makeSystem({
      name: system.name,
      aggregates: {
        account: { releases: { 1: accounts } },
        reports: { releases: { 1: reports } },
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
