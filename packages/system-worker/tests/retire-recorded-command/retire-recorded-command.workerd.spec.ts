import { RecordedCommandSchema } from '@zerospin/core/contracts/RecordedCommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Schema from 'effect/Schema';
import { expect, it, vi } from 'vitest';

import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';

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
  const parent = (
    await source.admitDirectSystemCommand({
      command: {
        ...dispatcher,
        kind: 'system',
        commandName: 'dispatchReservation',
        contractVersion: 1,
        payload,
      },
    })
  ).result;
  if (parent._tag !== 'Success') expect.fail(JSON.stringify(parent));
  expect(parent.success.serviceIndex).toBe(1);
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  const recovery = { timeout: 10_000 };
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(source);
      return runInDurableObject(source, ({ db, schema }) =>
        db.select().from(schema.finalizedPosition).get(),
      );
    }, recovery)
    .toMatchObject({ compactedThroughIndex: 1 });
  const { parents, deliveries } = await runInDurableObject(
    source,
    ({ db, schema }) => ({
      parents: db.select().from(schema.commands).all(),
      deliveries: db.select().from(schema.commandOperationOutbox).all(),
    }),
  );
  expect(parents).toEqual([]);
  expect(deliveries).toMatchObject([
    {
      serviceIndex: 1,
      serviceVersion: 2,
      operationIndex: 0,
      destinationOutcome: null,
    },
  ]);
  const frozen = Schema.decodeUnknownSync(
    Schema.fromJsonString(RecordedCommandSchema),
  )(deliveries[0]!.command);
  expect(frozen).toMatchObject({
    type: 'service',
    command: {
      ...reservations,
      commandName: 'createReservation',
      contractVersion: 1,
    },
  });
  expect(frozen.continuation).toBeUndefined();
  await expect
    .poll(() => unavailable.mock.calls, recovery)
    .toContainEqual([
      {
        source: { systemId, serviceName: 'dispatcher' },
        position: { sourceIndex: 1, operationIndex: 0 },
        command: frozen.command,
      },
    ]);
  expect(
    (await destination.getServiceCommand({ serviceIndex: 1 })).result,
  ).toEqual({ _tag: 'Success', success: null });

  expect((await catalog.retireRelease(dispatcher)).result).toEqual({
    _tag: 'Success',
    success: {
      status: 'blocked',
      release: dispatcher,
      blockers: [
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
              commandId: frozen.command.id,
              serviceIndex: 1,
            },
          ],
        },
      ],
    },
  });
  const pinned = {
    _tag: 'Success',
    success: {
      status: 'blocked',
      release: reservations,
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
  };
  expect((await catalog.retireRelease(reservations)).result).toEqual(pinned);

  unavailable.mockRestore();
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(source);
      return runInDurableObject(source, ({ db, schema }) =>
        db.select().from(schema.commandOperationOutbox).all(),
      );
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
        ...frozen.command,
        serviceIndex: 1,
        outcome: { result: { _tag: 'Success' } },
      },
    });
  expect((await catalog.retireRelease(reservations)).result).toEqual(pinned);
  for (const release of [dispatcher, reservations]) {
    expect((await catalog.retireRelease(release)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release },
    });
  }
  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { ...parent.success, outcome: { result: { _tag: 'Success' } } },
  });
}, 30_000);
