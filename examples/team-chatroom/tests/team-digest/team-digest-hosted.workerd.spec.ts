import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Inspect the exact hosted attempt and interrupt its release Worker reply. */
import { getHostedReleases } from '../../../../packages/system-worker/src/hostedBundleManifest.ts';
import { SCHEDULER_ACTIVATION_KEY } from '../../../../packages/system-worker/src/SystemRepo/initialize/activateScheduling.ts';
import { PENDING_OWNER_INITIALIZATION } from '../../../../packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { deferAlarm } from '../selection/deferAlarm.ts';

import { system } from './system.ts';

const credential = 'team-digest-hosted';
const spec = makeSystemSpec({ system });
const modules = getHostedReleases(spec).map((release, index) => ({
  release,
  buildSha256: (index + 1).toString(16).repeat(64),
}));
const pins = modules.map((module, index) => ({
  ...module,
  installationId: crypto.randomUUID(),
  versionId: `release-${index + 1}`,
  namespaceIds: { Repo: 'owner' },
}));

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('resumes the hosted attempt and publishes its receipt after losing a scheduler reply', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const deploy = (input: unknown) =>
    catalog.hostedDeployment(credential, input);
  const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  const nextAttempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  const begin = {
    action: 'begin',
    ...attempt,
    spec,
    modules,
    expectedServingOrder: 0,
    expectedCatalogOrder: 0,
  };
  const receipt = { action: 'receipt', ...attempt };
  const control = 'digest-scheduler-reply/control';
  const reconciled = 'digest-scheduler-reply/hosted/reconciled';
  const reply = 'digest-scheduler-reply/hosted/reply';
  await env.BUCKET.put(control, 'hosted');
  try {
    expect(await deploy(begin)).toMatchObject({ status: 'ready' });
    await runInDurableObject(catalog, (_, { storage }) => {
      deferAlarm(storage);
    });
    const deployment = deploy({ action: 'commit', ...attempt, pins });
    try {
      await Promise.race([
        expect
          .poll(() => env.BUCKET.head(reconciled), { timeout: 10_000 })
          .not.toBeNull(),
        deployment.then(() =>
          expect.fail('Deployment finished before the scheduler reply'),
        ),
      ]);
      expect(await (await env.BUCKET.get(reconciled))?.json()).toEqual([]);
      expect(await deploy(receipt)).toEqual({ status: 'pending' });
      expect(await deploy({ ...begin, ...nextAttempt })).toEqual({
        status: 'pending',
      });
      await runInDurableObject(catalog, (_, { storage: { kv } }) => {
        expect(kv.get(SCHEDULER_ACTIVATION_KEY)).toMatchObject({
          page: { actorNames: [] },
        });
      });
    } finally {
      await env.BUCKET.delete(control);
      await env.BUCKET.put(reply, '');
    }
    await expect(deployment).rejects.toThrow();
    expect(await deploy(receipt)).toEqual({ status: 'pending' });
  } finally {
    await env.BUCKET.delete(control);
  }

  await evictDurableObject(catalog);
  expect(await runDurableObjectAlarm(catalog)).toBe(true);
  await expect
    .poll(() => deploy(receipt), { timeout: 8_000 })
    .toMatchObject({
      status: 'complete',
      outcome: 'activated',
      servingAttemptId: attempt.attemptId,
      servingOrder: attempt.acceptanceOrder,
    });
  await runInDurableObject(catalog, (_, { storage: { kv } }) => {
    expect(kv.get(SCHEDULER_ACTIVATION_KEY)).toBeUndefined();
    expect(kv.get(PENDING_OWNER_INITIALIZATION)).toBeUndefined();
  });
}, 30_000);
