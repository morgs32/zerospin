import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { env, exports, withEnv } from 'cloudflare:workers';
import { afterEach, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Same-package Worker classes, one extra level under repo-lifecycle. */
import { AggregateChain } from '../../../src/AggregateChain/AggregateChain.ts';
import { SystemRepo } from '../../../src/SystemRepo/SystemRepo.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { system } from './system.ts';

const organization = { aggregateName: 'organization', aggregateVersion: 1 };
const users = { serviceName: 'users', serviceVersion: 1 };
const spec = makeSystemSpec({ system });
const blocked = {
  _tag: 'Failure',
  failure: { code: 'owner-release-not-ready' },
};
const modules = [
  { release: users, buildSha256: 'a'.repeat(64) },
  { release: organization, buildSha256: 'b'.repeat(64) },
];
const credential = 'hosted-readiness';
const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
const pins = modules.map(module => ({
  ...module,
  installationId: crypto.randomUUID(),
  versionId: 'v1',
  namespaceIds: { Repo: 'owner' },
}));

afterEach(() => vi.restoreAllMocks());

/*
 * 1. Install the catalog for an existing Organization.
 * 2. Hold the admission reply and check access through the live SystemRepo.
 * 3. Allow successful application, then check the same release after eviction.
 */
it('gates a hosted Organization on its profile outcome and retains readiness through eviction', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (_, state) => {
    // The fixture has a second facade for the hosted environment. Leave
    // recovery armed without racing the default facade's alarm.
    const setAlarm = state.storage.setAlarm.bind(state.storage);
    vi.spyOn(state.storage, 'setAlarm').mockImplementation(() =>
      setAlarm(Date.now() + 60_000),
    );
    const repo = new SystemRepo(state, routing);
    // 1. The selected instance already exists when pins are installed.
    await repo.awaitStartup();
    await repo.registerAggregate({
      aggregateName: 'organization',
      aggregateId: 'acme',
    });
    expect(
      await withEnv(routing, () =>
        repo.hostedDeployment(credential, {
          action: 'begin',
          ...attempt,
          spec,
          modules,
          expectedServingOrder: 0,
          expectedCatalogOrder: 0,
        }),
      ),
    ).toMatchObject({ status: 'ready' });
    let admitted = false;
    const release = Promise.withResolvers<void>();
    const admit = AggregateChain.prototype.admitServiceSelection;
    vi.spyOn(
      AggregateChain.prototype,
      'admitServiceSelection',
    ).mockImplementation(async function (this: AggregateChain, input) {
      const result = await admit.call(this, input);
      admitted = result.result._tag === 'Success';
      await release.promise;
      return result;
    });
    const deployment = withEnv(routing, () =>
      repo.hostedDeployment(credential, {
        action: 'commit',
        ...attempt,
        pins,
      }),
    );
    // 2. Catalog availability is needed for admission, while public access is closed.
    try {
      await expect.poll(() => admitted).toBe(true);
      expect(
        (await repo.getAcceptedSystemSpec(organization)).result,
      ).toMatchObject({ _tag: 'Success', success: { hash: spec.hash } });
      expect(
        (await repo.getExecutableOwnerSpec(organization)).result,
      ).toMatchObject(blocked);
    } finally {
      release.resolve();
    }
    // 3. Observe the durable completion fence.
    expect(await deployment).toMatchObject({ outcome: 'activated' });
    expect(
      (await repo.getExecutableOwnerSpec(organization)).result,
    ).toMatchObject({ _tag: 'Success', success: { hash: spec.hash } });
  });
  await evictDurableObject(catalog);
  expect(
    (await catalog.getExecutableOwnerSpec(organization)).result,
  ).toMatchObject({ _tag: 'Success', success: { hash: spec.hash } });
});
