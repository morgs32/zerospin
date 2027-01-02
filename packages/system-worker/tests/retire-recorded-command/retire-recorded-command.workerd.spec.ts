import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect, it, vi } from 'vitest';

import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { activateReleaseRetirements } from '../activateReleaseRetirements.ts';

import { system } from './system.ts';

it('holds the emitting release through frozen command delivery after parent compaction', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await catalog.initialize()).result._tag).toBe('Success');

  const dispatcher = { serviceName: 'dispatcher', serviceVersion: 2 };
  const reservations = { serviceName: 'reservations', serviceVersion: 1 };
  const systemId = getInstanceSystemId();
  const sourceName = `sc_${systemId}/dispatcher`;
  const source = env.SERVICE_CHAIN.getByName(sourceName);
  const destination = env.SERVICE_CHAIN.getByName(
    `sc_${systemId}/reservations`,
  );
  const payload = JSON.stringify({
    reservationId: 'rsv_retire',
    expiresAt: 60_000,
  });
  using unavailable = vi
    .spyOn(ServiceChain.prototype, 'admitFromServiceChain')
    .mockRejectedValue(new Error('Reservations admission is unavailable'));
  const command = {
    ...dispatcher,
    origin: 'direct' as const,
    commandName: 'dispatchReservation',
    contractVersion: 1,
    payload,
  };
  const { result: parent } = await source.admitDirectCommand({ command });
  if (parent._tag !== 'Success') expect.fail(JSON.stringify(parent));
  expect(parent.success.serviceIndex).toBe(1);
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  const recovery = { timeout: 10_000 };
  const readSource = () =>
    runInDurableObject(source, ({ db, schema }) => ({
      compacted: db.select().from(schema.finalizedPosition).get()
        ?.compactedThroughIndex,
      parents: db.select().from(schema.commands).all(),
      deliveries: db.select().from(schema.commandOperationOutbox).all(),
    }));
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(source);
      return (await readSource()).compacted;
    }, recovery)
    .toBe(1);
  const { parents, deliveries } = await readSource();
  const position = { serviceIndex: 1, operationIndex: 0 };
  expect(parents).toEqual([]);
  expect(deliveries).toMatchObject([
    {
      ...position,
      serviceVersion: 2,
      admissionRefused: 0,
      disposition: null,
      result: null,
      finalizedAt: null,
    },
  ]);
  const child = {
    ...reservations,
    commandName: 'createReservation',
    contractVersion: 1,
    payload,
  };
  expect(JSON.parse(deliveries[0]!.command)).toEqual({
    type: 'service',
    command: child,
  });
  await expect
    .poll(() => unavailable.mock.calls, recovery)
    .toContainEqual([
      {
        source: { systemId, serviceName: 'dispatcher' },
        position: { sourceIndex: 1, operationIndex: 0 },
        command: child,
      },
    ]);
  expect(
    (await destination.getServiceCommand({ serviceIndex: 1 })).result,
  ).toEqual({ _tag: 'Success', success: null });

  expect((await catalog.reconcileReleaseUse(dispatcher)).result).toEqual({
    _tag: 'Success',
    success: [
      {
        release: dispatcher,
        status: 'active',
        repoName: sourceName,
        repoType: 'ServiceChain',
        durableObjectId: source.id.toString(),
        registrationId: expect.any(String),
        work: [
          {
            step: 'recorded-command-awaiting-destination-outcome',
            ...position,
          },
        ],
      },
    ],
  });
  const pinned = {
    _tag: 'Failure',
    failure: {
      code: 'system-spec-invalid',
      extra: {
        blockers: [
          {
            status: 'dependency',
            source: dispatcher,
            caller: 'dispatchReservation',
            binding: 'command',
            release: reservations,
            contractName: 'createReservation',
            contractVersion: 1,
          },
        ],
      },
    },
  };
  expect(await activateReleaseRetirements([reservations])).toMatchObject(
    pinned,
  );

  const releases = [dispatcher, reservations];
  expect((await activateReleaseRetirements(releases))._tag).toBe('Success');
  expect(
    (await catalog.retireReleases([...releases].reverse())).result,
  ).toEqual({
    _tag: 'Success',
    success: { status: 'retiring', releases },
  });
  expect(
    (
      await destination.admitDirectCommand({
        command: { ...child, origin: 'direct' },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });

  unavailable.mockRestore();
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(source);
      return (await readSource()).deliveries;
    }, recovery)
    .toEqual([]);
  await expect
    .poll(
      async () =>
        (await destination.getServiceCommand({ serviceIndex: 1 })).result,
      recovery,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        ...child,
        serviceIndex: 1,
        outcome: { _tag: 'Success' },
      },
    });
  await expect
    .poll(async () => (await catalog.retireReleases(releases)).result, recovery)
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases },
    });
  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { ...parent.success, outcome: { _tag: 'Success' } },
  });
}, 30_000);
