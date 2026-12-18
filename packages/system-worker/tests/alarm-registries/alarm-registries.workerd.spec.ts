import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, RpcTarget } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeOutboxQueue } from '../../src/makeOutboxQueue/makeOutboxQueue.ts';
import { makeRecoveryRegistry } from '../../src/makeRecoveryRegistry/makeRecoveryRegistry.ts';
import { makeWakeRegistry } from '../../src/makeWakeRegistry/makeWakeRegistry.ts';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import type { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';

import config, { system } from './system.ts';

beforeEach(async () => {
  await reset();
  const repo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await repo.registerSystemSpec({ spec: makeSystemSpec({ system }) })).result
      ._tag,
  ).toBe('Success');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe('Repo alarm registries', () => {
  it('settles covered outbox callers before a later failure and cools only uncovered callers', async () => {
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    let now = Date.now() + 86_400_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const sends: number[] = [];
    const attach = (
      archive: ServiceVersionArchive,
      ctx: DurableObjectState,
    ) => {
      const cursor = () => ctx.storage.kv.get<number>('cursor') ?? 7;
      return makeOutboxQueue({
        RpcTarget,
        managedRuntime: config.managedRuntime,
        runInvocation: runWorkerInvocation,
        background: promise => ctx.waitUntil(promise),
        db: archive.db,
        name: 'controlled',
        recoveryRegistry: makeRecoveryRegistry(archive.repoAlarms),
        outboxTable: archive.schema.commands,
        indexColumnName: 'serviceIndex',
        storage: {
          hasPending: (through = 10) => cursor() < Math.min(10, through),
          readPage: (through = 10) =>
            cursor() < Math.min(10, through)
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
      const later = config.managedRuntime.runPromiseExit(outbox.drain(10));
      const first = config.managedRuntime.runPromise(outbox.drain(8));
      await entered.promise;
      await first;
      expect(ctx.storage.kv.get('cursor')).toBe(8);
      release.resolve();
      const failure = await later;
      expect(Exit.isFailure(failure)).toBe(true);
      await config.managedRuntime.runPromise(outbox.drain(8));
      now += 100;
      const blocked = await config.managedRuntime.runPromiseExit(
        outbox.drain(10),
      );
      if (Exit.isSuccess(failure) || Exit.isSuccess(blocked)) {
        expect.fail('Expected the lost reply');
      }
      expect(blocked.cause).toBe(failure.cause);
      await archive.alarm();
      expect(sends).toEqual([8, 9]);
    });
    await evictDurableObject(repo);
    await runInDurableObject(repo, (archive, ctx) => {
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

  it('arms before commit and serializes alarm retirement against producers', async () => {
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    await runInDurableObject(repo, async (archive, { storage }) => {
      const { repoAlarms } = archive;
      const now = Date.now() + 86_400_000;
      vi.spyOn(Date, 'now').mockReturnValue(now);
      let commits = 0;
      const append = Effect.sync(() => ++commits).pipe(
        repoAlarms.commitWithRecovery,
      );
      vi.spyOn(storage, 'setAlarm').mockRejectedValueOnce(
        new Error('arm failed'),
      );
      expect(Exit.isFailure(await Effect.runPromiseExit(append))).toBe(true);
      expect(commits).toBe(0);
      const rollback = Effect.sync(() =>
        storage.transactionSync(() => {
          storage.kv.put('producer', 1);
          throw new Error('rollback');
        }),
      ).pipe(repoAlarms.commitWithRecovery);
      expect(Exit.isFailure(await Effect.runPromiseExit(rollback))).toBe(true);
      expect(storage.kv.get('producer')).toBeUndefined();
      expect(await storage.getAlarm()).toBe(now);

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
      expect(commits).toBe(0);
      release.resolve();
      await Promise.all([pass, producer]);
      expect(commits).toBe(1);
      expect(await storage.getAlarm()).toBe(now);
    });
  });

  it('replaces the executing-pass watchdog with the durable deadline', async () => {
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    await runInDurableObject(repo, async (archive, { storage }) => {
      await storage.deleteAlarm();
      const start = Date.now() + 86_400_000;
      let now = start;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      let deadline: number | null = now + 600_000;
      const registry = makeWakeRegistry(archive.repoAlarms);
      registry.register('expiry', {
        readNextWakeAt: () => deadline,
        run: Effect.gen(function* () {
          expect(yield* Effect.promise(() => storage.getAlarm())).toBe(
            now + 1_000,
          );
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
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    await runInDurableObject(repo, async (archive, { storage }) => {
      await storage.deleteAlarm();
      const start = Date.now() + 86_400_000;
      let now = start;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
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
          if (attempts === 1) return yield* Effect.fail('reply-lost');
          pending = false;
        }),
      });
      registry.register('overdue', {
        readNextWakeAt: () => (pending ? start - 1 : null),
        run: Effect.void,
      });
      await expect(archive.alarm()).rejects.toBeDefined();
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
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    await runInDurableObject(repo, async (archive, { storage }) => {
      await storage.deleteAlarm();
      const start = Date.now() + 86_400_000;
      let now = start;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      let failRead = true;
      const registry = makeWakeRegistry(archive.repoAlarms);
      registry.register('expiry', {
        readNextWakeAt: () => {
          if (failRead) throw new Error('Cannot derive the current deadline');
          return now + 600_000;
        },
        run: Effect.void,
      });
      expect(
        Exit.isFailure(
          await Effect.runPromise(Effect.exit(registry.reconcile())),
        ),
      ).toBe(true);
      expect(await storage.getAlarm()).toBe(start + 1_000);
      await storage.setAlarm(start - 1);
      expect(
        Exit.isFailure(
          await Effect.runPromise(Effect.exit(registry.reconcile())),
        ),
      ).toBe(true);
      expect(await storage.getAlarm()).toBe(start + 1_000);
      failRead = false;
      await Effect.runPromise(registry.reconcile());
      expect(await storage.getAlarm()).toBe(start + 1_000);

      now += 1_000;
      await storage.deleteAlarm();
      failRead = true;
      await expect(archive.alarm()).rejects.toBeDefined();
      expect(await storage.getAlarm()).toBe(start + 2_000);
      now += 1_000;
      await storage.deleteAlarm();
      failRead = false;
      await archive.alarm();
      expect(await storage.getAlarm()).toBe(now + 600_000);
      await storage.deleteAlarm();
    });
  });

  it('keeps the earlier Agent deadline while a delivery is live', async () => {
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    await runInDurableObject(repo, async (archive, { storage }) => {
      const recovery = makeRecoveryRegistry(archive.repoAlarms);
      const ten = Date.UTC(2099, 0, 1, 10);
      let now = ten - 250;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      let deadline: number | null = ten;
      let delivered = 0;
      const wakes = makeWakeRegistry(archive.repoAlarms);
      wakes.register('expiry', {
        readNextWakeAt: () => deadline,
        run: Effect.sync(() => {
          if (deadline !== null && now >= deadline) {
            delivered++;
            deadline = null;
          }
        }),
      });
      await Effect.runPromise(wakes.reconcile());
      const held = Promise.withResolvers<void>();
      let pending = true;
      recovery.register(
        'delivery',
        Effect.promise(() => held.promise),
        () => pending,
      );
      await archive.alarm();
      expect(await storage.getAlarm()).toBe(ten);

      now = ten;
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
});
