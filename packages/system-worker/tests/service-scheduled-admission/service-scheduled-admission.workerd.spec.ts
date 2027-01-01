import type { ScheduledServiceAdmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it } from 'vitest';

import { serviceChainNameUtils } from '../../src/ServiceChain/serviceChainName.ts';

import { makeReservationSystem, system } from './system.ts';

afterEach(reset);

it('recovers a lost scheduled admission after handoff and admits the next occurrence once', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result,
  ).toMatchObject({ _tag: 'Success' });
  expect((await catalog.initialize()).result).toMatchObject({
    _tag: 'Success',
  });

  const key = {
    systemId: getInstanceSystemId(),
    serviceName: 'reservations',
  };
  const chain = env.SERVICE_CHAIN.getByName(
    Effect.runSync(serviceChainNameUtils.makeName(key)),
  );
  const command = {
    serviceName: key.serviceName,
    serviceVersion: 1,
    commandName: 'createReservation',
    contractVersion: 1,
  };
  expect(
    (
      await chain.executeDirectCommand({
        command: {
          ...command,
          origin: 'direct',
          payload: JSON.stringify({
            reservationId: 'rsv_trigger',
            expiresAt: 0,
          }),
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });

  const first = {
    ...command,
    origin: 'scheduled',
    hook: 'actor:reminder',
    schedule: { key: 'reminder', sourceIndex: 1 },
    payload: JSON.stringify({ reservationId: 'rsv_first', expiresAt: 1 }),
  } satisfies typeof ScheduledServiceAdmissionSchema.Type;

  await expect(
    chain.admitScheduledServiceCommand(first).then(reply => {
      expect(reply.result).toMatchObject({
        _tag: 'Success',
        success: { serviceIndex: 2 },
      });
      throw new Error('Lost the admission reply');
    }),
  ).rejects.toThrow('Lost the admission reply');
  await evictDurableObject(chain);

  expect(
    (
      await catalog.registerSystemSpec({
        spec: makeSystemSpec({ system: makeReservationSystem(2) }),
      })
    ).result,
  ).toMatchObject({ _tag: 'Success' });

  const successor = {
    ...first,
    serviceVersion: 2,
    payload: JSON.stringify({ reservationId: 'rsv_successor', expiresAt: 2 }),
  };
  const recovered = (await chain.admitScheduledServiceCommand(successor))
    .result;
  expect(recovered).toMatchObject({
    _tag: 'Success',
    success: { serviceIndex: 2 },
  });
  expect((await chain.admitScheduledServiceCommand(first)).result).toEqual(
    recovered,
  );

  // A successor can derive a different command and payload for this pair.
  // Recovery still reports the one admitted original.
  expect(
    (
      await chain.admitScheduledServiceCommand({
        ...successor,
        hook: 'owner',
        commandName: 'otherCommand',
        contractVersion: 2,
      })
    ).result,
  ).toEqual(recovered);
  expect((await chain.getServiceCommand({ serviceIndex: 3 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });

  const original = (await chain.executeCommand({ serviceIndex: 2 })).result;
  if (original._tag !== 'Success' || recovered._tag !== 'Success') {
    expect.fail('Expected the original scheduled command evaluation');
  }
  expect(original.success).toMatchObject({
    id: recovered.success.id,
    serviceVersion: 1,
    serviceIndex: 2,
    origin: 'scheduled',
    schedule: first.schedule,
    payload: first.payload,
    outcome: { _tag: 'Success' },
  });
  expect(original.success).not.toHaveProperty('nodeId');

  const nextSchedule = { ...first.schedule, sourceIndex: 2 };
  expect(
    (
      await chain.admitScheduledServiceCommand({
        ...first,
        schedule: nextSchedule,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-schedule-dispatcher-inactive' },
  });

  expect(
    (
      await chain.admitScheduledServiceCommand({
        ...successor,
        hook: 'owner',
        schedule: nextSchedule,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });

  expect(
    (
      await chain.admitScheduledServiceCommand({
        ...successor,
        schedule: { ...nextSchedule, sourceIndex: 3 },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-schedule-source-position-invalid' },
  });

  const next = { ...successor, schedule: nextSchedule };
  const accepted = (await chain.admitScheduledServiceCommand(next)).result;
  expect(accepted).toMatchObject({
    _tag: 'Success',
    success: { serviceIndex: 3 },
  });
  expect((await chain.admitScheduledServiceCommand(next)).result).toEqual(
    accepted,
  );
  expect((await chain.getServiceCommand({ serviceIndex: 4 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
});
