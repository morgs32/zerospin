import type { ScheduledServiceAdmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, exports, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, vi } from 'vitest';

import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { serviceChainNameUtils } from '../../src/ServiceChain/serviceChainName.ts';
import { serviceVersionRepoNameUtils } from '../../src/ServiceVersionRepo/serviceVersionRepoName.ts';
import { activateReleaseRetirements } from '../activateReleaseRetirements.ts';
import { testIn } from '../workerdProject.ts';

import { makeReservationSystem, system } from './system.ts';

afterEach(reset);
const it = testIn('service-scheduled-admission');
const wakeTest = testIn('service-scheduled-wake');

wakeTest(
  'rejects physical Actor pages outside the ServiceVersionRepo address before waking either Repo',
  async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect(
      (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
        .result._tag,
    ).toBe('Success');
    expect((await catalog.initialize()).result._tag).toBe('Success');

    const key = {
      systemId: getInstanceSystemId(),
      serviceName: 'reservations',
      serviceVersion: 1,
    };
    const actorKey = {
      ...key,
      actorName: 'reminder',
      actorVersion: 1,
      identity: { team: 'team-one' },
    };
    const repo = env.SERVICE_VERSION_REPO.getByName(
      Effect.runSync(serviceVersionRepoNameUtils.makeName(key)),
    );
    const actor = env.SERVICE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(serviceActorVersionRepoNameUtils.makeName(actorKey)),
    );

    expect((await repo.activateScheduling([actorKey])).result._tag).toBe(
      'Success',
    );
    const deadline = Date.UTC(2100, 0);
    const clearAndDefer = async (
      _: unknown,
      { storage }: DurableObjectState,
    ) => {
      const setAlarm = storage.setAlarm.bind(storage);
      vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
        setAlarm(deadline),
      );
      await storage.deleteAlarm();
    };
    await runInDurableObject(repo, clearAndDefer);
    await runInDurableObject(actor, clearAndDefer);

    const readAlarms = () =>
      Promise.all([
        runInDurableObject(repo, (_, { storage }) => storage.getAlarm()),
        runInDurableObject(actor, (_, { storage }) => storage.getAlarm()),
      ]);

    for (const patch of [
      { systemId: 'another-system' },
      { serviceName: 'another-owner' },
      { serviceVersion: 2 },
    ]) {
      expect(
        (await repo.activateScheduling([actorKey, { ...actorKey, ...patch }]))
          .result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'actor-capability-mismatch' },
      });
      expect(await readAlarms()).toEqual([null, null]);
    }

    expect((await repo.activateScheduling([actorKey])).result._tag).toBe(
      'Success',
    );
    expect(await readAlarms()).toEqual([deadline, deadline]);
  },
);

it('recovers a lost scheduled admission after handoff and admits the next occurrence once', async () => {
  const catalog = exports.SystemRepo.getByName('system');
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
  const predecessor = { serviceName: key.serviceName, serviceVersion: 1 };
  expect(await activateReleaseRetirements([predecessor])).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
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
  expect(
    (await chain.executeCommand({ serviceIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { outcome: { _tag: 'Success' } },
  });
  expect((await activateReleaseRetirements([predecessor]))._tag).toBe(
    'Success',
  );
  await expect
    .poll(
      async () => {
        await runDurableObjectAlarm(catalog);
        return (await catalog.retireReleases([predecessor])).result;
      },
      { timeout: 5_000 },
    )
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [predecessor] },
    });
  // Retirement does not erase the original admission or release assignment.
  expect((await chain.admitScheduledServiceCommand(first)).result).toEqual(
    recovered,
  );
  expect((await chain.getServiceCommand({ serviceIndex: 4 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
});

wakeTest(
  'recovers a ServiceVersionRepo schedule after losing the Chain admission reply',
  async () => {
    const systemId = getInstanceSystemId();
    const serviceName = 'reservations';
    const serviceVersion = 1;
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect(
      (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
        .result._tag,
    ).toBe('Success');
    expect((await catalog.initialize()).result._tag).toBe('Success');

    const chain = env.SERVICE_CHAIN.getByName(
      Effect.runSync(serviceChainNameUtils.makeName({ systemId, serviceName })),
    );
    const repo = env.SERVICE_VERSION_REPO.getByName(
      `svr_${systemId}/${serviceName}/${serviceVersion}`,
    );
    const firstDeadline = Date.UTC(2099, 0, 1);
    const nextDeadline = Date.UTC(2099, 0, 2);
    let now = firstDeadline - 60_000;
    using _clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    expect(
      (
        await chain.executeDirectCommand({
          command: {
            origin: 'direct',
            serviceName,
            serviceVersion,
            commandName: 'createReservation',
            contractVersion: 1,
            payload: JSON.stringify({
              reservationId: 'rsv_wake_source',
              expiresAt: 0,
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });

    const pending = () =>
      runInDurableObject(repo, ({ db, schema }) =>
        db.select().from(schema.commandSchedules).all(),
      );
    await expect.poll(pending).toMatchObject([
      { key: 'first-wake', dueAt: firstDeadline, sourceIndex: 1 },
      { key: 'later-wake', dueAt: nextDeadline, sourceIndex: 1 },
    ]);
    // Hold original delivery so replay cannot retire the occurrence ahead of
    // the recovered wake. The Chain still commits admission before losing its reply.
    const deliver = ServiceVersionRepo.prototype.deliverCommands;
    const delivery = vi
      .spyOn(ServiceVersionRepo.prototype, 'deliverCommands')
      .mockImplementation(function (this: ServiceVersionRepo, commands) {
        if (commands.some(command => command.origin === 'scheduled')) {
          return Promise.reject(new Error('Scheduled original paused'));
        }
        return deliver.call(this, commands);
      });
    const namespace = env.SERVICE_CHAIN;
    const chainName = Effect.runSync(
      serviceChainNameUtils.makeName({ systemId, serviceName }),
    );
    const offer = vi.fn(
      async (input: typeof ScheduledServiceAdmissionSchema.Type) => {
        const reply = await namespace
          .getByName(chainName)
          .admitScheduledServiceCommand(input);
        expect(reply.result).toMatchObject({
          _tag: 'Success',
          success: { serviceIndex: 2 },
        });
        throw new Error('Lost the scheduler admission reply');
      },
    );
    const routing = {
      ...env,
      SERVICE_CHAIN: new Proxy(namespace, {
        get(binding, member) {
          if (member !== 'getByName') return Reflect.get(binding, member);
          return (name: string) =>
            new Proxy(binding.getByName(name), {
              get(stub, method) {
                return method === 'admitScheduledServiceCommand'
                  ? offer
                  : Reflect.get(stub, method);
              },
            });
        },
      }),
    };
    now = firstDeadline;
    await expect(
      runInDurableObject(repo, instance =>
        withEnv(routing, () => instance.onAlarm()),
      ),
    ).rejects.toThrow('Lost the scheduler admission reply');
    expect(offer).toHaveBeenCalledTimes(1);
    const first = { key: 'first-wake', sourceIndex: 1 };
    const admitted = (await chain.readScheduledCommandAdmission(first)).result;
    expect(admitted).toMatchObject({
      _tag: 'Success',
      success: { ownerIndex: 2 },
    });

    expect(await pending()).toMatchObject([
      { key: 'first-wake' },
      { key: 'later-wake' },
    ]);
    await evictDurableObject(repo);
    await runInDurableObject(repo, instance =>
      withEnv(routing, () => instance.onAlarm()),
    );
    expect(offer).toHaveBeenCalledTimes(1);
    expect((await chain.readScheduledCommandAdmission(first)).result).toEqual(
      admitted,
    );
    expect(await pending()).toMatchObject([{ key: 'later-wake' }]);
    expect((await chain.getServiceCommand({ serviceIndex: 3 })).result).toEqual(
      { _tag: 'Success', success: null },
    );

    delivery.mockRestore();
    await evictDurableObject(chain);
    expect(
      (await chain.executeCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: { _tag: 'Success' } },
    });
    now = nextDeadline;
    await runInDurableObject(repo, instance => instance.onAlarm());
    expect(
      (await chain.executeCommand({ serviceIndex: 3 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        schedule: { key: 'later-wake', sourceIndex: 1 },
        outcome: { _tag: 'Success' },
      },
    });
    expect(await pending()).toEqual([]);
    expect((await chain.getServiceCommand({ serviceIndex: 4 })).result).toEqual(
      { _tag: 'Success', success: null },
    );
  },
);
