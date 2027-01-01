import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, RpcTarget } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { makeOutboxQueue } from '../../src/makeOutboxQueue/makeOutboxQueue.ts';
import { makeRecoveryRegistry } from '../../src/makeRecoveryRegistry/makeRecoveryRegistry.ts';
import { makeWakeRegistry } from '../../src/makeWakeRegistry/makeWakeRegistry.ts';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';

import config, { system } from './system.ts';

function archiveStub() {
  const key = {
    systemId: getInstanceSystemId(),
    serviceName: 'dispatcher',
    serviceVersion: 1,
    firstServiceIndex: 1,
  };
  return Effect.runSync(ServiceVersionArchive.getRepo({ key }));
}

// Keep real alarm dispatch in the future. Each test controls when the pass starts.
const start = Date.UTC(2099, 0, 1, 10);
let now: number;
beforeEach(async () => {
  const repo = env.SYSTEM_REPO.getByName('system');
  const { result } = await repo.registerSystemSpec({
    spec: makeSystemSpec({ system }),
  });
  expect(result._tag).toBe('Success');
  now = start;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('settles covered outbox callers before a later failure and cools only uncovered callers', async () => {
  const repo = archiveStub();
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  const { managedRuntime } = config;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const sends: number[] = [];
  const attach = (archive: ServiceVersionArchive, ctx: DurableObjectState) => {
    const cursor = () => ctx.storage.kv.get<number>('cursor') ?? 7;
    const hasPending = (through = 10) => cursor() < Math.min(10, through);
    return makeOutboxQueue({
      RpcTarget,
      managedRuntime,
      runInvocation: runWorkerInvocation,
      background: promise => ctx.waitUntil(promise),
      db: archive.db,
      name: 'controlled',
      recoveryRegistry: makeRecoveryRegistry(archive.repoAlarms),
      outboxTable: archive.schema.commands,
      indexColumnName: 'serviceIndex',
      storage: {
        hasPending,
        readPage: through =>
          hasPending(through)
            ? [{ index: cursor() + 1, row: cursor() + 1 }]
            : [],
        acknowledge: ([index]) => {
          ctx.storage.kv.put('cursor', index!);
        },
      },
      subscriber: () =>
        Effect.succeed({
          receive: async ([index]: readonly number[]) => {
            sends.push(index!);
            if (index === 9 && sends.length === 2) {
              entered.resolve();
              await release.promise;
              throw Object.assign(new Error('reply lost'), {
                retryable: true,
              });
            }
            return Effect.runPromise(makeWorkerRpcEnvelope(Effect.void));
          },
        }),
    });
  };
  await runInDurableObject(repo, async (archive, ctx) => {
    const outbox = attach(archive, ctx);
    const later = managedRuntime.runPromiseExit(outbox.drain(10));
    const first = managedRuntime.runPromise(outbox.drain(8));
    await entered.promise;
    await first;
    expect(ctx.storage.kv.get('cursor')).toBe(8);
    release.resolve();
    const failure = await later;
    await managedRuntime.runPromise(outbox.drain(8));
    now += 100;
    const blocked = await managedRuntime.runPromiseExit(outbox.drain(10));
    if (Exit.isSuccess(failure) || Exit.isSuccess(blocked)) {
      expect.fail('Expected the lost reply');
    }
    expect(Cause.squash(failure.cause)).toMatchObject({
      message: 'reply lost',
      retryable: true,
    });
    expect(blocked.cause).toBe(failure.cause);
    await archive.alarm();
    expect(sends).toEqual([8, 9]);
  });
  await evictDurableObject(repo);
  await runInDurableObject(repo, (archive, ctx) => {
    expect(ctx.storage.kv.get('cursor')).toBe(8);
    attach(archive, ctx);
  });
  expect(await runDurableObjectAlarm(repo)).toBe(true);
  await expect
    .poll(() =>
      runInDurableObject(repo, (_, ctx) => ctx.storage.kv.get('cursor')),
    )
    .toBe(10);
  expect(sends).toEqual([8, 9, 9, 10]);
  await runDurableObjectAlarm(repo);
  expect(
    await runInDurableObject(repo, (_, ctx) => ctx.storage.getAlarm()),
  ).toBeNull();
});

it('does not commit when the alarm cannot be armed', async () => {
  await runInDurableObject(archiveStub(), async (archive, { storage }) => {
    const commit = vi.fn();
    const append = archive.repoAlarms.commitWithRecovery(Effect.sync(commit));
    vi.spyOn(storage, 'setAlarm').mockRejectedValueOnce(
      new Error('arm failed'),
    );
    await expect(Effect.runPromise(append)).rejects.toThrow('arm failed');
    expect(commit).not.toHaveBeenCalled();
  });
});

it('retains the alarm when a producer rolls back', async () => {
  await runInDurableObject(archiveStub(), async (archive, { storage }) => {
    const rollback = Effect.sync(() =>
      storage.transactionSync(() => {
        storage.kv.put('producer', 1);
        throw new Error('rollback');
      }),
    ).pipe(archive.repoAlarms.commitWithRecovery);
    await expect(Effect.runPromise(rollback)).rejects.toThrow('rollback');
    expect(storage.kv.get('producer')).toBeUndefined();
    expect(await storage.getAlarm()).toBe(now);
  });
});

it('serializes alarm retirement against producers', async () => {
  await runInDurableObject(archiveStub(), async (archive, { storage }) => {
    await storage.setAlarm(now);
    const commit = vi.fn();
    const append = archive.repoAlarms.commitWithRecovery(Effect.sync(commit));
    const retiring = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const remove = storage.deleteAlarm.bind(storage);
    vi.spyOn(storage, 'deleteAlarm').mockImplementationOnce(async () => {
      retiring.resolve();
      await release.promise;
      return remove();
    });
    const pass = archive.onAlarm();
    await retiring.promise;
    const producer = Effect.runPromise(append);
    expect(commit).not.toHaveBeenCalled();
    release.resolve();
    await Promise.all([pass, producer]);
    expect(commit).toHaveBeenCalledOnce();
    expect(await storage.getAlarm()).toBe(now);
  });
});

it('replaces the executing-pass watchdog with the durable deadline', async () => {
  await runInDurableObject(archiveStub(), async (archive, { storage }) => {
    let deadline: number | null = now + 600_000;
    const registry = makeWakeRegistry(archive.repoAlarms);
    registry.register('expiry', {
      readNextWakeAt: () => deadline,
      run: Effect.promise(async () => {
        expect(await storage.getAlarm()).toBe(now + 1_000);
        if (deadline !== null) deadline = now + 600_000;
      }),
    });
    expect(await storage.getAlarm()).toBeNull();
    await Effect.runPromise(registry.reconcile());
    expect(await storage.getAlarm()).toBe(start + 600_000);
    now = start + 10_000;
    deadline = now + 600_000;
    await Effect.runPromise(registry.reconcile());
    expect(await storage.getAlarm()).toBe(start + 600_000);

    now = start + 600_000;
    await storage.deleteAlarm();
    await archive.alarm();
    expect(await storage.getAlarm()).toBe(start + 1_200_000);
    deadline = null;
    await archive.alarm();
    expect(await storage.getAlarm()).toBeNull();
  });
});

it('retries pending delivery without spinning on an overdue deadline', async () => {
  await runInDurableObject(archiveStub(), async (archive, { storage }) => {
    let attempts = 0;
    let pending = true;
    const registry = makeWakeRegistry(archive.repoAlarms);
    registry.register('delivery', {
      readNextWakeAt: () => (pending ? now + 1_000 : null),
      run: Effect.gen(function* () {
        expect(yield* Effect.promise(() => storage.getAlarm())).toBe(
          now + 1_000,
        );
        attempts += 1;
        if (attempts === 1) return yield* Effect.fail(new Error('reply lost'));
        pending = false;
      }),
    });
    registry.register('overdue', {
      readNextWakeAt: () => (pending ? start - 1 : null),
      run: Effect.void,
    });
    await expect(archive.alarm()).rejects.toThrow('reply lost');
    expect(await storage.getAlarm()).toBe(start + 1_000);
    await Effect.runPromise(registry.reconcile());
    expect(await storage.getAlarm()).toBe(start + 1_000);
    now += 1_000;
    await storage.deleteAlarm();
    await archive.alarm();
    expect(attempts).toBe(2);
    expect(await storage.getAlarm()).toBeNull();
  });
});

it('retains a retry alarm when reading the deadline fails', async () => {
  await runInDurableObject(archiveStub(), async (archive, { storage }) => {
    let failRead = true;
    const failure = new Error('Cannot derive the current deadline');
    const wakes = makeWakeRegistry(archive.repoAlarms);
    wakes.register('expiry', {
      readNextWakeAt: () => {
        if (failRead) throw failure;
        return now + 600_000;
      },
      run: Effect.void,
    });
    await expect(Effect.runPromise(wakes.reconcile())).rejects.toThrow(failure);
    expect(await storage.getAlarm()).toBe(start + 1_000);
    await storage.setAlarm(start - 1);
    await expect(Effect.runPromise(wakes.reconcile())).rejects.toThrow(failure);
    expect(await storage.getAlarm()).toBe(start + 1_000);
    failRead = false;
    await Effect.runPromise(wakes.reconcile());
    expect(await storage.getAlarm()).toBe(start + 1_000);

    now += 1_000;
    await storage.deleteAlarm();
    failRead = true;
    await expect(archive.alarm()).rejects.toThrow(failure);
    expect(await storage.getAlarm()).toBe(start + 2_000);
    now += 1_000;
    await storage.deleteAlarm();
    failRead = false;
    await archive.alarm();
    expect(await storage.getAlarm()).toBe(now + 600_000);
  });
});

it('keeps the earlier scheduled deadline while a delivery is live', async () => {
  await runInDurableObject(archiveStub(), async (archive, { storage }) => {
    const recovery = makeRecoveryRegistry(archive.repoAlarms);
    const expiry = start + 250;
    let delivered = 0;
    const wakes = makeWakeRegistry(archive.repoAlarms);
    wakes.register('expiry', {
      readNextWakeAt: () => (delivered ? null : expiry),
      run: Effect.sync(() => {
        if (now >= expiry && !delivered) delivered++;
      }),
    });
    expect(() =>
      wakes.register('expiry', {
        readNextWakeAt: () => null,
        run: Effect.void,
      }),
    ).toThrow('Wake operation already registered: expiry');
    await Effect.runPromise(wakes.reconcile());
    const held = Promise.withResolvers<void>();
    let pending = true;
    recovery.register(
      'delivery',
      Effect.promise(() => held.promise),
      () => pending,
    );
    expect(() =>
      recovery.register('delivery', Effect.void, () => false),
    ).toThrow('Recovery operation already registered: delivery');
    await archive.alarm();
    expect(await storage.getAlarm()).toBe(expiry);

    now = expiry;
    await archive.alarm();
    expect(delivered).toBe(1);
    expect(await storage.getAlarm()).toBe(now + 1_000);
    pending = false;
    held.resolve();
    await expect
      .poll(async () => {
        await archive.alarm();
        return storage.getAlarm();
      })
      .toBeNull();
  });
});
