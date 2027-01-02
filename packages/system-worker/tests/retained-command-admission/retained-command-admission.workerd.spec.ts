import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import {
  getAggregateVersionChain,
  getServiceVersionChain,
} from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import {
  listPinnedOwnerReleases,
  readExecutingSystemSpec,
} from '../../src/workerConfiguration/workerConfiguration.ts';
import { activateReleaseRetirements } from '../activateReleaseRetirements.ts';
import { accountV2 } from '../aggregate-time/accountV2.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { pinnedOlderConfig } from './system.ts';

const retired = { _tag: 'Failure', failure: { code: 'owner-release-retired' } };
const succeeded = { _tag: 'Success' };
beforeEach(async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const first = makeSystemSpec({ system: pinnedOlderConfig().system });
  const current = readExecutingSystemSpec();
  const ownerReleases = listPinnedOwnerReleases();
  expect(Object.keys(current.aggregates.account!.releases)).toEqual(['3']);
  expect(Object.keys(current.services.reservations!.releases)).toEqual(['2']);
  expect(
    (
      await catalog.registerSystemSpec({
        spec: first,
        ownerReleases: ownerReleases.filter(pin => pin.specHash === first.hash),
      })
    ).result._tag,
  ).toBe('Success');
  expect(
    (await catalog.registerSystemSpec({ spec: current, ownerReleases })).result
      ._tag,
  ).toBe('Success');
  expect((await catalog.initialize()).result._tag).toBe('Success');
});

afterEach(() => reset());

it('enrolls an omitted Aggregate branch on the first query of a new instance', async () => {
  const systemId = getInstanceSystemId();
  const aggregateId = 'acc_first_read';
  const db = makeQueryDbVersion({ models: accountV2.models });
  const api = getNativeSystemApi(systemId);
  expect(
    await Effect.runPromise(
      api.executeAggregateQuery({
        aggregateId,
        aggregateName: 'account',
        aggregateVersion: 2,
        query: db.findMany(reservationV1),
      }),
    ),
  ).toEqual([]);

  const chain = env.AGGREGATE_CHAIN.getByName(
    `ac_${systemId}/${aggregateId}/account`,
  );
  const enrollment = await runInDurableObject(chain, ({ db, schema }) => ({
    admittedThroughIndex: db.select().from(schema.commandProgress).get()
      ?.admittedThroughIndex,
    releases: db.select().from(schema.replaySubscribers).all(),
  }));
  expect(enrollment.admittedThroughIndex).toBe(0);
  expect(enrollment.releases).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ aggregateVersion: 1 }),
      expect.objectContaining({
        aggregateVersion: 2,
        branchFrom: 1,
        initializationThroughIndex: 0,
        pendingBranchFloor: null,
      }),
    ]),
  );
});

it('AggregateChain refuses System use of an Actor-only command without admitting or advancing the recorded producer', async () => {
  const systemId = getInstanceSystemId();
  const aggregateId = 'acc_actor_only';
  const chain = env.AGGREGATE_CHAIN.getByName(
    `ac_${systemId}/${aggregateId}/account`,
  );
  const command = {
    aggregateName: 'account',
    aggregateVersion: 3,
    aggregateId,
    commandName: 'receiveCommand',
    contractVersion: 1,
    payload: '{}',
  };
  const diagnostic = 'command-admission-grant-invalid';
  const direct = await chain.admitDirectCommand({
    command: { ...command, origin: 'direct' },
  });
  expect(direct.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: diagnostic },
  });

  const position = { sourceIndex: 1, operationIndex: 0 };
  const delivery = await chain.admitFromServiceChain({
    source: { systemId, serviceName: 'reservations' },
    position,
    command,
  });
  expect(delivery.result).toMatchObject({
    _tag: 'Success',
    success: { _tag: 'AdmissionRefused', diagnostic, position, command },
  });
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 1 })).result,
  ).toEqual({ _tag: 'Success', success: null });
  expect(
    await runInDurableObject(chain, ({ db, schema }) =>
      db.select().from(schema.recordedCommandCheckpoints).all(),
    ),
  ).toEqual([]);
});

it('ServiceChain refuses System use of an external implementation without admitting or advancing the recorded producer', async () => {
  const systemId = getInstanceSystemId();
  const chain = env.SERVICE_CHAIN.getByName(`sc_${systemId}/reservations`);
  const command = {
    serviceName: 'reservations',
    serviceVersion: 1,
    commandName: 'recordReservationWork',
    contractVersion: 1,
    payload: JSON.stringify({ reservationId: 'rsv_external' }),
  };
  const diagnostic = 'command-admission-grant-invalid';
  const direct = await chain.admitDirectCommand({
    command: { ...command, origin: 'direct' },
  });
  expect(direct.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: diagnostic },
  });

  const position = { sourceIndex: 1, operationIndex: 0 };
  const delivery = await chain.admitFromAggregateChain({
    source: { systemId, aggregateName: 'account', aggregateId: 'acc_external' },
    position,
    command,
  });
  expect(delivery.result).toMatchObject({
    _tag: 'Success',
    success: { _tag: 'AdmissionRefused', diagnostic, position, command },
  });
  expect((await chain.getServiceCommand({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect(
    await runInDurableObject(chain, ({ db, schema }) =>
      db.select().from(schema.recordedCommandCheckpoints).all(),
    ),
  ).toEqual([]);
});

it('executes fresh direct and recorded commands on the omitted Aggregate release until retirement', async () => {
  const release = { aggregateName: 'account', aggregateVersion: 1 };
  const aggregateId = 'acc_historical';
  const systemId = getInstanceSystemId();
  const chain = env.AGGREGATE_CHAIN.getByName(
    `ac_${systemId}/${aggregateId}/account`,
  );
  const command = {
    ...release,
    aggregateId,
    origin: 'direct' as const,
    commandName: 'observeTime',
    contractVersion: 1,
    payload: '{}',
  };
  expect((await chain.executeDirectCommand({ command })).result).toMatchObject({
    _tag: 'Success',
    success: succeeded,
  });

  const delivery = {
    source: { systemId, serviceName: 'reservations' },
    position: { sourceIndex: 1, operationIndex: 0 },
    command: {
      ...release,
      aggregateId,
      commandName: command.commandName,
      contractVersion: 1,
      payload: '{}',
    },
  };
  const { result: admission } = await chain.admitFromServiceChain(delivery);
  if (admission._tag === 'Failure') expect.fail(admission.failure.message);
  if ('_tag' in admission.success) expect.fail(admission.success.diagnostic);
  const { id, destinationIndex } = admission.success;
  expect(destinationIndex).toBe(2);
  expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
  const history = await Effect.runPromise(
    getAggregateVersionChain({ key: { ...release, aggregateId, systemId } }),
  );
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommand({ aggregateIndex: 2 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        id,
        ...delivery.command,
        aggregateIndex: 2,
        origin: 'operation',
        operationIndex: 0,
        outcome: succeeded,
      },
    });

  const catalog = env.SYSTEM_REPO.getByName('system');
  expect(
    (
      await activateReleaseRetirements([release], () =>
        makeSystemSpec({ system: pinnedOlderConfig().system }),
      )
    )._tag,
  ).toBe('Success');
  await expect
    .poll(async () => (await catalog.retireReleases([release])).result, {
      timeout: 5_000,
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [release] },
    });
  expect((await chain.admitDirectCommand({ command })).result).toMatchObject(
    retired,
  );
  const fresh = {
    ...delivery,
    position: { sourceIndex: 2, operationIndex: 0 },
  };
  expect((await chain.admitFromServiceChain(fresh)).result).toMatchObject(
    retired,
  );
  expect((await chain.admitFromServiceChain(delivery)).result).toEqual(
    admission,
  );
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 3 })).result,
  ).toEqual({ _tag: 'Success', success: null });
}, 20_000);

it('executes fresh Service work and its external continuation on the omitted release until retirement', async () => {
  const release = { serviceName: 'reservations', serviceVersion: 1 };
  const systemId = getInstanceSystemId();
  const chain = env.SERVICE_CHAIN.getByName(`sc_${systemId}/reservations`);
  const command = {
    ...release,
    origin: 'direct' as const,
    commandName: 'performReservationWork',
    contractVersion: 1,
    payload: JSON.stringify({
      reservationId: 'rsv_historical',
      expiresAt: 60000,
      mode: 'success',
    }),
  };
  expect((await chain.executeDirectCommand({ command })).result).toMatchObject({
    _tag: 'Success',
    success: succeeded,
  });
  const history = await Effect.runPromise(
    getServiceVersionChain({ key: { ...release, systemId } }),
  );
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommand({ serviceIndex: 2 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        commandName: 'recordReservationObservation',
        origin: 'continuation',
        serviceIndex: 2,
        sourceIndex: 1,
        operationIndex: expect.any(Number),
        serviceVersion: 1,
        outcome: { _tag: 'Success', success: null },
      },
    });

  const catalog = env.SYSTEM_REPO.getByName('system');
  expect(
    (
      await activateReleaseRetirements([release], () =>
        makeSystemSpec({ system: pinnedOlderConfig().system }),
      )
    )._tag,
  ).toBe('Success');
  await expect
    .poll(async () => (await catalog.retireReleases([release])).result, {
      timeout: 5_000,
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [release] },
    });
  expect((await chain.admitDirectCommand({ command })).result).toMatchObject(
    retired,
  );
  expect((await chain.getServiceCommand({ serviceIndex: 3 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
}, 20_000);
