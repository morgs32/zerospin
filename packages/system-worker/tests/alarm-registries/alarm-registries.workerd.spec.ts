import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeRecoveryRegistry } from '../../src/makeRecoveryRegistry/makeRecoveryRegistry.ts';
import { makeWakeRegistry } from '../../src/makeWakeRegistry/makeWakeRegistry.ts';

import { system } from './system.ts';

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
          deadline = now + 600_000;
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
      await Effect.runPromise(registry.reconcile());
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

  it('preserves an overdue recovery alarm when another producer takes a hold', async () => {
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    await runInDurableObject(repo, async (archive, { storage }) => {
      const recovery = makeRecoveryRegistry(archive.repoAlarms);
      let now = Date.now() + 86_400_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      await Effect.runPromise(recovery.hold('first'));
      const due = now + 1_000;
      expect(await storage.getAlarm()).toBe(due);
      now = due + 1;
      await Effect.runPromise(recovery.hold('second'));
      expect(await storage.getAlarm()).toBe(due);
    });
  });

  it('releases the last recovery hold at 9:59 and delivers the 10:00 Agent wake', async () => {
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    await runInDurableObject(repo, async (archive, { storage }) => {
      const recovery = makeRecoveryRegistry(archive.repoAlarms);
      const ten = Date.UTC(2099, 0, 1, 10);
      let now = ten - 60_000;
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
      await Effect.runPromise(recovery.hold('delivery'));
      expect(await storage.getAlarm()).toBe(now + 1_000);
      await Effect.runPromise(recovery.release('delivery'));
      expect(await storage.getAlarm()).toBe(ten);

      now = ten;
      await archive.alarm();
      expect(delivered).toBe(1);
      expect(await storage.getAlarm()).toBeNull();
    });
  });

  it('protects an interrupted recovery pass until a later dispatch finishes it', async () => {
    const repo = env.SERVICE_VERSION_ARCHIVE.getByName(
      `sva_${getInstanceSystemId()}/dispatcher/1/1`,
    );
    await runInDurableObject(repo, async (archive, { storage }) => {
      const recovery = makeRecoveryRegistry(archive.repoAlarms);
      let now = Date.now() + 86_400_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      let attempts = 0;
      recovery.register(
        'delivery-proof',
        Effect.gen(function* () {
          expect(yield* Effect.promise(() => storage.getAlarm())).toBe(
            now + 1_000,
          );
          if (++attempts === 1) return yield* Effect.interrupt;
          yield* recovery.release('delivery-proof');
        }),
      );
      await Effect.runPromise(recovery.hold('delivery-proof'));
      await expect(archive.alarm()).rejects.toBeDefined();
      expect(await storage.getAlarm()).toBe(now + 1_000);
      now += 1_000;
      await archive.alarm();
      expect(attempts).toBe(2);
      expect(await storage.getAlarm()).toBeNull();
    });
  });
});
