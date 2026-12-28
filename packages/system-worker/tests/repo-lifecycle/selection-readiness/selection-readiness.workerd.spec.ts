import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env, exports, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Same-package Worker classes, one extra level under repo-lifecycle. */
import { AggregateChain } from '../../../src/AggregateChain/AggregateChain.ts';
import { aggregateVersionRepoNameUtils } from '../../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { getAggregateVersionRepo } from '../../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getServiceVersionRepo } from '../../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { SystemRepo } from '../../../src/SystemRepo/SystemRepo.ts';
import {
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
} from '../../../src/SystemRepo/systemRepoDbConfig.ts';
import { getInstanceSystemId } from '../../../src/workerConfiguration/getInstanceSystemId.ts';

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
const systemId = getInstanceSystemId();
const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
const pins = modules.map(module => ({
  ...module,
  installationId: crypto.randomUUID(),
  versionId: 'v1',
  namespaceIds: { Repo: 'owner' },
}));

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

const acme = { systemId, ...organization, aggregateId: 'acme' };
const pin = {
  repoType: 'AggregateVersionRepo' as const,
  repoName: Effect.runSync(aggregateVersionRepoNameUtils.makeName(acme)),
  release: organization,
  durableObjectId: 'repo',
  registrationId: 'pinned',
};
const visible = { _tag: 'Success', success: { hash: spec.hash } };

function hostedFixture(state: DurableObjectState) {
  // A second facade drives the hosted deployment in this fixture. Keep the
  // alarm armed without letting the default facade race the same attempt.
  const setAlarm = state.storage.setAlarm.bind(state.storage);
  vi.spyOn(state.storage, 'setAlarm').mockImplementation(() =>
    setAlarm(Date.now() + 60_000),
  );
  const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
  return { routing, repo: new SystemRepo(state, routing) };
}

const begin = {
  action: 'begin',
  ...attempt,
  spec,
  modules,
  expectedServingOrder: 0,
  expectedCatalogOrder: 0,
};
const commit = { action: 'commit', ...attempt, pins };

/*
 * 1. Install the catalog for an existing Organization.
 * 2. Hold the admission reply and check access through the live SystemRepo.
 * 3. Allow successful application, then check the same release after eviction.
 * 4. Refuse a later deployment without revoking the prior pin.
 * 5. Hold another instance without closing Acme.
 */
it('gates a hosted Organization on its profile outcome and retains readiness through eviction', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (_, state) => {
    const { repo, routing } = hostedFixture(state);
    // 1. The selected instance already exists when pins are installed.
    await repo.awaitStartup();
    await repo.registerAggregate({
      aggregateName: 'organization',
      aggregateId: 'acme',
    });
    expect(
      await withEnv(routing, () => repo.hostedDeployment(credential, begin)),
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
      repo.hostedDeployment(credential, commit),
    );
    // 2. Catalog availability is needed for admission, while public access is closed.
    try {
      await expect.poll(() => admitted).toBe(true);
      expect(
        (await repo.getExecutableOwnerSpec(organization, 'acme')).result,
      ).toMatchObject(blocked);
      expect((await repo.registerReleaseUse(pin)).result).toMatchObject(
        blocked,
      );
      expect(
        (await repo.getAcceptedSystemSpec(organization)).result,
      ).toMatchObject(visible);
      expect(
        (await repo.getExecutableOwnerSpec(organization)).result,
      ).toMatchObject(blocked);
    } finally {
      release.resolve();
    }
    // 3. Observe the durable completion fence.
    expect(await deployment).toMatchObject({ outcome: 'activated' });
    expect((await repo.registerReleaseUse(pin)).result._tag).toBe('Success');
    expect((await repo.releaseReleaseUse(pin)).result._tag).toBe('Success');
    expect(
      (await repo.getExecutableOwnerSpec(organization)).result,
    ).toMatchObject(visible);

    // 4. A later catalog installs both pins, then its new release fails startup.
    const next = { ...organization, aggregateVersion: 2 };
    const previous = system.aggregates.organization.releases[1];
    const branch = upgradeAggregate({ branchFrom: previous, version: 2 });
    const candidate = makeSystemSpec({
      system: makeSystem({
        name: system.name,
        services: system.services,
        aggregates: { organization: { releases: { 1: previous, 2: branch } } },
      }),
    });
    const added = { release: next, buildSha256: 'c'.repeat(64) };
    const nextAttempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
    Reflect.set(routing, getOwnerReleaseBindingName(next), {
      async awaitAggregateStartup() {
        throw new Error('hosted-owner-adapter-refused');
      },
    });
    expect(
      await withEnv(routing, () =>
        repo.hostedDeployment(credential, {
          action: 'begin',
          ...nextAttempt,
          spec: candidate,
          modules: [...modules, added],
          expectedServingOrder: 1,
          expectedCatalogOrder: 1,
        }),
      ),
    ).toMatchObject({ status: 'ready' });
    expect(
      await withEnv(routing, () =>
        repo.hostedDeployment(credential, {
          action: 'commit',
          ...nextAttempt,
          pins: [
            ...pins,
            {
              ...added,
              installationId: crypto.randomUUID(),
              versionId: 'v2',
              namespaceIds: { Repo: 'branch' },
            },
          ],
        }),
      ),
    ).toMatchObject({ outcome: 'failed' });
    expect(
      (await repo.getExecutableOwnerSpec(next, 'acme')).result,
    ).toMatchObject(blocked);
    expect(
      (await repo.getExecutableOwnerSpec(organization, 'acme')).result._tag,
    ).toBe('Success');
  });
  await evictDurableObject(catalog);
  expect(
    (await catalog.getExecutableOwnerSpec(organization, 'acme')).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      aggregates: { organization: { releases: { 1: { version: 1 } } } },
    },
  });

  // 5. The new ID must receive its own initial selection. While that call is
  // pending the previously ready Organization remains available.
  const hold = Promise.withResolvers<void>();
  let beaconAdmitted = false;
  vi.restoreAllMocks();
  const admit = AggregateChain.prototype.admitServiceSelection;
  vi.spyOn(
    AggregateChain.prototype,
    'admitServiceSelection',
  ).mockImplementation(async function (this: AggregateChain, input) {
    const result = await admit.call(this, input);
    if (input.binding.aggregateId === 'beacon') {
      beaconAdmitted = result.result._tag === 'Success';
      await hold.promise;
    }
    return result;
  });
  const beacon = catalog.getExecutableOwnerSpec(organization, 'beacon');
  try {
    await expect.poll(() => beaconAdmitted).toBe(true);
    expect(
      (await catalog.getExecutableOwnerSpec(organization, 'acme')).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        aggregates: { organization: { releases: { 1: { version: 1 } } } },
      },
    });
  } finally {
    hold.resolve();
  }
  expect((await beacon).result).toMatchObject({
    _tag: 'Success',
    success: {
      aggregates: { organization: { releases: { 1: { version: 1 } } } },
    },
  });
});

/*
 * 1. Hold local startup after pin installation.
 * 2. Let delivery finish and hold the release's evaluation reply.
 * 3. Change only the evidence or attempt and check that access stays closed.
 */
it.each(['missing', 'failed', 'superseded'] as const)(
  'keeps the Organization closed when the awaited result is %s',
  async fault => {
    const catalog = exports.SystemRepo.getByName('system');
    await runInDurableObject(catalog, async (_, state) => {
      const { routing, repo } = hostedFixture(state);
      await repo.awaitStartup();
      await repo.registerAggregate({
        aggregateName: acme.aggregateName,
        aggregateId: acme.aggregateId,
      });
      expect(
        await withEnv(routing, () => repo.hostedDeployment(credential, begin)),
      ).toMatchObject({ status: 'ready' });
      const owner = await Effect.runPromise(
        getAggregateVersionRepo({ key: acme }),
      );
      const started = Promise.withResolvers<void>();
      const open = Promise.withResolvers<void>();
      const awaiting = Promise.withResolvers<void>();
      const confirm = Promise.withResolvers<void>();
      Reflect.set(routing, 'AGGREGATE_VERSION_REPO', {
        getByName: () => ({
          async awaitStartup() {
            started.resolve();
            await open.promise;
            return owner.awaitStartup();
          },
          async awaitEvaluatedCommand(position: { aggregateIndex: number }) {
            awaiting.resolve();
            await confirm.promise;
            const reply = await owner.awaitEvaluatedCommand(position);
            if (reply.result._tag === 'Failure' || fault === 'superseded') {
              return reply;
            }
            const evaluated = reply.result.success;
            const outcome =
              fault === 'missing'
                ? undefined
                : {
                    ...evaluated.outcome,
                    result: {
                      _tag: 'Failure',
                      failure: {
                        _tag: 'ZerospinError',
                        code: 'fixture-refused',
                        message: 'fixture refused',
                        status: null,
                        extra: null,
                      },
                    },
                  };
            return {
              ...reply,
              result: { _tag: 'Success', success: { ...evaluated, outcome } },
            };
          },
        }),
      });
      const deployment = withEnv(routing, () =>
        repo.hostedDeployment(credential, commit),
      );
      // 1. The accepted pin is not itself a grant.
      try {
        await started.promise;
        expect(
          (await repo.getAcceptedSystemSpec(organization)).result,
        ).toMatchObject(visible);
        expect(
          (await repo.getExecutableOwnerSpec(organization, 'acme')).result,
        ).toMatchObject(blocked);
      } finally {
        open.resolve();
      }
      // 2. The source has already released its pending work. A read and a
      // retained capability must still wait for the destination outcome.
      try {
        await awaiting.promise;
        const source = await Effect.runPromise(
          getServiceVersionRepo({ key: { systemId, ...users } }),
        );
        expect(
          (await source.getRepoTableRows({ tableName: 'subscriptions' }))
            .result,
        ).toMatchObject({
          _tag: 'Success',
          success: { rows: [{ acknowledgedIndex: 0 }] },
        });
        expect(
          (await source.getRepoTableRows({ tableName: 'pendingChanges' }))
            .result,
        ).toMatchObject({ _tag: 'Success', success: { rows: [] } });
        expect(
          (await repo.getExecutableOwnerSpec(organization, 'acme')).result,
        ).toMatchObject(blocked);
        expect((await repo.registerReleaseUse(pin)).result).toMatchObject(
          blocked,
        );
        if (fault === 'superseded') {
          const kv = state.storage.kv;
          const pending = kv.get<IOwnerInitialization>(
            PENDING_OWNER_INITIALIZATION,
          );
          if (!pending?.hosted) throw new Error('Missing hosted attempt');
          kv.put(PENDING_OWNER_INITIALIZATION, {
            ...pending,
            hosted: {
              ...pending.hosted,
              attemptId: crypto.randomUUID(),
              acceptanceOrder: 2,
            },
          });
        }
      } finally {
        confirm.resolve();
      }
      // 3. No result from the old or unsuccessful attempt grants access.
      if (fault === 'superseded') {
        await expect(deployment).rejects.toMatchObject({
          code: 'system-spec-not-accepted',
        });
      } else {
        expect(await deployment).toMatchObject({
          outcome: 'failed',
          reason: 'selection-outcome-' + fault,
        });
      }
      expect(
        (await repo.getExecutableOwnerSpec(organization, 'acme')).result,
      ).toMatchObject(blocked);
    });
  },
);
