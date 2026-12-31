import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import {
  getOwnerReleaseBindingName,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env, exports, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Same-package Worker classes, one extra level under repo-lifecycle. */
import { membershipV1 } from '../../../../../examples/team-chatroom/src/zerospin/models/membershipV1.ts';
import { exposed as profile } from '../../../../../examples/team-chatroom/tests/selection/exposedProfileV1.ts';
import { AggregateChain } from '../../../src/AggregateChain/AggregateChain.ts';
import { aggregateVersionRepoNameUtils } from '../../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { getAggregateVersionRepo } from '../../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getNativeSystemApi } from '../../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getSystemSpec } from '../../../src/getSystemSpec/getSystemSpec.ts';
import { resolveServiceSubscription } from '../../../src/makeSelectionFanoutQueue/selectionEnrollment.ts';
import { getServiceChain } from '../../../src/ServiceChain/getServiceChain.ts';
import { getServiceVersionRepo } from '../../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { SystemRepo } from '../../../src/SystemRepo/SystemRepo.ts';
import {
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
} from '../../../src/SystemRepo/systemRepoDbConfig.ts';
import { getInstanceSystemId } from '../../../src/workerConfiguration/getInstanceSystemId.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { readRepoStorage } from '../readRepoStorage.ts';

import { system, upgraded } from './system.ts';

const organization = { aggregateName: 'organization', aggregateVersion: 1 };
const users = { serviceName: 'users', serviceVersion: 1 };
const spec = makeSystemSpec({ system });
const blocked = {
  _tag: 'Failure',
  failure: { code: 'owner-release-not-ready' },
};
const branch = { ...organization, aggregateVersion: 2 };
const modules = [
  { release: branch, buildSha256: 'd'.repeat(64) },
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
  delete env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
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

// Keep recovery armed without letting initialization race the inspected calls.
function deferCatalogAlarm(storage: DurableObjectStorage) {
  const setAlarm = storage.setAlarm.bind(storage);
  vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
    setAlarm(Date.UTC(2100, 0)),
  );
}

function hostedFixture(state: DurableObjectState) {
  deferCatalogAlarm(state.storage);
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
const next = { ...organization, aggregateVersion: 3 };
const candidate = makeSystemSpec({ system: upgraded });
const added = { release: next, buildSha256: 'c'.repeat(64) };
const nextPin = {
  ...added,
  installationId: crypto.randomUUID(),
  versionId: 'v3',
  namespaceIds: { Repo: 'branch' },
};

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

    // 1 — The selected instance already exists when pins are installed.
    await repo.awaitStartup();
    await repo.registerAggregate({
      aggregateName: 'organization',
      aggregateId: 'acme',
    });
    expect(
      await withEnv(routing, () => repo.hostedDeployment(credential, begin)),
    ).toMatchObject({ status: 'ready' });
    const chain = Effect.runSync(AggregateChain.getRepo({ key: acme }));
    // Hold background execution. The Chain can finalize the start immediately,
    // but the exact release still has to apply it before access opens.
    await runInDurableObject(chain, (_, state) => {
      const set = state.storage.setAlarm.bind(state.storage);
      vi.spyOn(state.storage, 'setAlarm').mockImplementation(() =>
        set(Date.UTC(2100, 0)),
      );
    });
    const api = getNativeSystemApi(getInstanceSystemId());
    const organizationV2 = system.aggregates.organization.releases[2];
    const read = api.executeAggregateQuery({
      ...branch,
      aggregateId: 'acme',
      query: makeQueryDbVersion(organizationV2).findMany(profile),
    });
    const write = api.executeSystemAggregateCommand(organizationV2, {
      aggregateId: 'acme',
      contractName: 'addTeamMember',
      payload: { userId: 'ready-member' },
    });
    env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY = credential;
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

    // 2 — Catalog availability is needed for admission, while public access is closed.
    try {
      await expect.poll(() => admitted).toBe(true);
      const refused = { value: { code: 'owner-release-not-ready' } };
      expect(
        Exit.findErrorOption(await Effect.runPromiseExit(read)),
      ).toMatchObject(refused);
      expect(
        Exit.findErrorOption(await Effect.runPromiseExit(write)),
      ).toMatchObject(refused);
      expect(
        await runInDurableObject(chain, ({ db, schema }) =>
          db.select().from(schema.commandProgress).get(),
        ),
      ).toMatchObject({ admittedThroughIndex: 1, finalizedThroughIndex: 1 });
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

    // 3 — Observe the durable completion fence.
    expect(await deployment).toMatchObject({ outcome: 'activated' });
    expect(await Effect.runPromise(read)).toEqual([]);
    expect((await Effect.runPromise(write))._tag).toBe('Success');
    expect(
      await Effect.runPromise(
        api.executeAggregateQuery({
          ...branch,
          aggregateId: 'acme',
          query: makeQueryDbVersion(organizationV2).findMany(membershipV1),
        }),
      ),
    ).toMatchObject([{ userId: 'ready-member' }]);
    delete env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    expect((await repo.registerReleaseUse(pin)).result._tag).toBe('Success');
    expect((await repo.releaseReleaseUse(pin)).result._tag).toBe('Success');
    expect(
      (await repo.getExecutableOwnerSpec(organization)).result,
    ).toMatchObject(visible);

    // 4 — The next catalog installs its pins, then the new release fails startup.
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
          pins: [...pins, nextPin],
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

  // 5 — The new ID must receive its own initial selection. While that call is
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
it.each(['missing', 'failed', 'replay-failed', 'superseded'] as const)(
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
      const successor = { ...acme, ...branch };
      const branchName = Effect.runSync(
        aggregateVersionRepoNameUtils.makeName(successor),
      );
      const original = await Effect.runPromise(
        getAggregateVersionRepo({ key: acme }),
      );
      const replay = await Effect.runPromise(
        getAggregateVersionRepo({ key: successor }),
      );
      const started = Promise.withResolvers<void>();
      const open = Promise.withResolvers<void>();
      const awaiting = Promise.withResolvers<void>();
      const confirm = Promise.withResolvers<void>();
      Reflect.set(routing, 'AGGREGATE_VERSION_REPO', {
        getByName: (name: string) => {
          const owner = name === branchName ? replay : original;
          return {
            async awaitStartup() {
              started.resolve();
              await open.promise;
              return owner.awaitStartup();
            },
            catchupCommands: (index: number) => owner.catchupCommands(index),
            async readEvaluatedCommand(position: { aggregateIndex: number }) {
              awaiting.resolve();
              await confirm.promise;
              const reply = await owner.readEvaluatedCommand(position);
              if (
                reply.result._tag === 'Failure' ||
                fault === 'superseded' ||
                (fault === 'replay-failed' && owner === original)
              ) {
                return reply;
              }
              const evaluated = reply.result.success;
              const outcome =
                fault === 'missing'
                  ? undefined
                  : {
                      finalizedAt: evaluated.outcome.finalizedAt,
                      _tag: 'Failure',
                      failure: {
                        _tag: 'ZerospinError',
                        code: 'fixture-refused',
                        message: 'fixture refused',
                        status: null,
                        extra: null,
                      },
                    };
              return {
                ...reply,
                result: { _tag: 'Success', success: { ...evaluated, outcome } },
              };
            },
          };
        },
      });
      const deployment = withEnv(routing, () =>
        repo.hostedDeployment(credential, commit),
      );

      // 1 — The accepted pin is not itself a grant.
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

      // 2 — The source has already released its pending work. A read and a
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

      // 3 — No result from the old or unsuccessful attempt grants access.
      if (fault === 'superseded') {
        await expect(deployment).rejects.toMatchObject({
          code: 'system-spec-not-accepted',
        });
      } else {
        expect(await deployment).toMatchObject({
          outcome: 'failed',
          reason:
            fault === 'missing'
              ? 'selection-outcome-missing'
              : 'selection-outcome-failed',
        });
      }
      expect(
        (await repo.getExecutableOwnerSpec(organization, 'acme')).result,
      ).toMatchObject(blocked);
      expect(
        (await repo.getExecutableOwnerSpec(branch, 'acme')).result,
      ).toMatchObject(blocked);
    });
  },
);

/*
 * 1. Activate both releases before Beacon exists.
 * 2. Address the branch first and inspect its inherited selection.
 * 3. Check that the original and the branch share one admission.
 */
it('replays the initial input before opening a new Organization on a branch', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (_, state) => {
    const { repo, routing } = hostedFixture(state);

    // 1 — Neither release has initialized Beacon.
    await repo.awaitStartup();
    expect(
      await withEnv(routing, () => repo.hostedDeployment(credential, begin)),
    ).toMatchObject({ status: 'ready' });
    expect(
      await withEnv(routing, () => repo.hostedDeployment(credential, commit)),
    ).toMatchObject({ outcome: 'activated' });

    // 2 — The new instance must initialize even though the branch cannot receive fresh input.
    const key = { systemId, ...branch, aggregateId: 'beacon' };
    const source = await Effect.runPromise(
      getServiceVersionRepo({ key: { systemId, ...users } }),
    );
    expect(
      (await repo.getExecutableOwnerSpec(branch, key.aggregateId)).result,
    ).toMatchObject({ _tag: 'Success', success: { hash: spec.hash } });
    expect(
      (await source.getRepoTableRows({ tableName: 'subscriptions' })).result,
    ).toMatchObject({
      success: {
        rows: [
          { aggregateId: 'beacon', aggregateVersion: 1, acknowledgedIndex: 0 },
        ],
      },
    });

    const [binding] = getServiceSelectionSubscriptions(spec, {
      ...key,
      aggregateVersion: 1,
    });
    if (!binding) expect.fail('Missing declared Organization subscription');
    const assignments = { source: { systemId, ...users }, binding, through: 0 };
    const chain = Effect.runSync(AggregateChain.getRepo({ key }));
    expect(
      (
        await chain.getServiceSelectionAssignments({
          ...assignments,
          source: { ...assignments.source, systemId: 'other' },
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'selection-binding-mismatch' },
    });

    // 3 — Both releases apply the same Chain assignment.
    expect(
      (await repo.getExecutableOwnerSpec(organization, key.aggregateId)).result
        ._tag,
    ).toBe('Success');
    expect(
      await runInDurableObject(chain, ({ db, schema }) =>
        db.select().from(schema.selectionAssignments).all(),
      ),
    ).toMatchObject([
      { aggregateVersion: 1, sourceIndex: 0, destinationIndex: 1 },
    ]);
  });
});

it('resolves an omitted Organization subscription through the pinned Users issuer', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (_, state) => {
    const { repo, routing } = hostedFixture(state);
    await repo.awaitStartup();
    const usersOnly = makeSystemSpec({ system: { ...system, aggregates: {} } });
    const later = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
    const usersPin = pins.find(pin => pin.release === users)!;
    const { release, buildSha256, installationId, versionId } = usersPin;
    const scope = { release, buildSha256, installationId };
    await withEnv(routing, async () => {
      await repo.hostedDeployment(credential, begin);
      expect(await repo.hostedDeployment(credential, commit)).toMatchObject({
        outcome: 'activated',
      });
      await repo.hostedDeployment(credential, {
        action: 'begin',
        ...later,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
        spec: usersOnly,
        modules: [{ release, buildSha256 }],
      });
      expect(
        await repo.hostedDeployment(credential, {
          action: 'commit',
          ...later,
          pins: [usersPin],
        }),
      ).toMatchObject({ outcome: 'activated' });
    });

    expect(
      (
        await repo.registerAggregate({
          aggregateName: 'organization',
          aggregateId: 'acme',
        })
      ).result._tag,
    ).toBe('Success');
    expect(
      Array.from(
        state.storage.kv.list({ prefix: 'pending-selection-enrollment/' }),
        ([, binding]) => binding,
      ),
    ).toEqual([
      {
        ...acme,
        ...users,
        actorName: 'memberProfilePublisher',
        actorVersion: 1,
        namespace: 'memberProfilePublisher',
      },
    ]);

    const hosted = { ...env, ZEROSPIN_SYSTEM_ID: systemId };
    Reflect.set(hosted, 'ZEROSPIN_VERSION_METADATA', { id: versionId });
    Reflect.set(hosted, 'ZEROSPIN_HOSTED_REGISTRATION', {
      getAcceptedSystemSpec(version: string, subscriber?: IOwnerRelease) {
        return repo.getHostedSystemSpec(credential, scope, version, subscriber);
      },
    });
    await withEnv(hosted, async () => {
      const current = await Effect.runPromise(getSystemSpec());
      expect(current.hash).toBe(usersOnly.hash);
      const executing = await Effect.runPromise(getSystemSpec(systemId, users));
      expect(executing.hash).toBe(usersOnly.hash);
      const [binding] = getServiceSelectionSubscriptions(spec, acme);
      if (!binding) expect.fail('Missing Organization subscription');
      const accepted = await Effect.runPromise(
        resolveServiceSubscription({
          key: { systemId, ...users },
          subscription: { subscriber: acme, binding },
          activate: async () => {},
          getSystemSpec,
        }),
      );
      expect(accepted).toEqual(binding);
      const foreign = await Effect.runPromiseExit(
        getSystemSpec('sys_other', { subscriber: organization }),
      );
      expect(Exit.findErrorOption(foreign)).toMatchObject({
        value: { code: 'repo-system-id-mismatch' },
      });
    });

    const denied = {
      _tag: 'Failure',
      failure: { code: 'system-spec-not-accepted' },
    };
    // The branch consumes replay and has no direct subscription of its own.
    expect(
      (await repo.getHostedSystemSpec(credential, scope, versionId, branch))
        .result,
    ).toMatchObject(denied);
    expect(
      (await repo.getHostedSystemSpec(credential, scope, 'stale', organization))
        .result,
    ).toMatchObject(denied);
    expect(
      (
        await repo.getHostedSystemSpec(credential, scope, versionId, {
          ...organization,
          systemId,
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-invalid' },
    });
  });
});

it('keeps Users readable and writable before the first Organization enrollment', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferCatalogAlarm(storage);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect(
      Array.from(storage.kv.list({ prefix: 'pending-selection-enrollment/' })),
    ).toEqual([]);
    expect((await repo.retireRelease(users)).result).toMatchObject({
      _tag: 'Success',
      success: {
        status: 'blocked',
        release: users,
        blockers: [organization, branch].map(source => ({
          status: 'dependency',
          source,
          caller: 'memberProfilePublisher',
          binding: 'subscription',
          release: users,
        })),
      },
    });
  });
  const chain = Effect.runSync(
    getServiceChain({ key: { systemId, ...users } }),
  );
  expect(
    (
      await chain.executeDirectCommand({
        command: {
          ...users,
          kind: 'system',
          origin: 'system',
          commandName: 'saveProfile',
          contractVersion: 1,
          payload: JSON.stringify({
            userId: 'alice',
            organizationId: 'acme',
            username: 'Alice',
          }),
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  const rows = await Effect.runPromise(
    getNativeSystemApi(systemId).executeServiceQuery({
      ...users,
      query: makeQueryDbVersion(system.services.users.releases[1]).findMany(
        system.services.users.releases[1].models.profile,
      ),
    }),
  );
  expect(rows).toMatchObject([{ username: 'Alice' }]);
  for (const release of [branch, organization]) {
    expect((await catalog.retireRelease(release)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release },
    });
  }
});

it('refuses a mixed subscription and authored read cycle before changing the hosted catalog', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const { organization: org } = spec.aggregates;
  const { users: publisher } = spec.services;
  if (!org?.releases[1] || !publisher?.releases[1])
    expect.fail('Missing fixture releases');
  const first = { ...org.releases[1], apiMethods: ['members'] };
  const body = {
    ...spec,
    aggregates: {
      organization: { ...org, releases: { ...org.releases, 1: first } },
    },
  };
  const cyclicBody = {
    ...body,
    services: {
      users: {
        ...publisher,
        releases: {
          1: {
            ...publisher.releases[1],
            aggregateApiGrants: [
              { ...organization, methods: ['members'] as const },
            ],
          },
        },
      },
    },
  };
  const cyclic = { ...cyclicBody, hash: hashSystemSpec(cyclicBody) };
  const servingBody = { ...body, aggregates: {} };
  const serving = { ...servingBody, hash: hashSystemSpec(servingBody) };
  const pendingSpec = { ...body, hash: hashSystemSpec(body) };
  const plainOrganization = {
    ...org,
    releases: {
      1: {
        name: organization.aggregateName,
        version: organization.aggregateVersion,
        apiMethods: ['members'],
        actors: {},
        contracts: {},
        models: {},
        trustedContracts: {},
        external: {},
      },
    },
    modelVersions: {},
    actorVersions: {},
    contractVersions: {},
  };
  const readOnlyBody = {
    ...cyclicBody,
    aggregates: { organization: plainOrganization },
  };
  const readOnly = { ...readOnlyBody, hash: hashSystemSpec(readOnlyBody) };
  const readFromV2Body = {
    ...readOnlyBody,
    services: {
      users: {
        ...publisher,
        releases: {
          1: publisher.releases[1],
          2: {
            ...cyclicBody.services.users.releases[1],
            version: 2,
            rebuildFrom: 1,
          },
        },
      },
    },
  };
  const readFromV2 = {
    ...readFromV2Body,
    hash: hashSystemSpec(readFromV2Body),
  };
  const v2Module = { ...modules[1], release: { ...users, serviceVersion: 2 } };
  const cycle =
    'Executable release dependency cycle: Aggregate organization@1 -[subscription]-> Service users@1 -[read]-> Aggregate organization@1.';
  await runInDurableObject(catalog, async (_, state) => {
    const { repo, routing } = hostedFixture(state);
    const deploy = (input: unknown) =>
      withEnv(routing, () => repo.hostedDeployment(credential, input));
    await repo.awaitStartup();
    expect(
      await deploy({ ...begin, spec: serving, modules: [modules[1]] }),
    ).toMatchObject({ status: 'ready' });
    expect(await deploy({ ...commit, pins: [pins[1]] })).toMatchObject({
      outcome: 'activated',
    });
    const storage = readRepoStorage(state.storage);
    const servingBefore = await deploy({ action: 'read' });
    expect(
      await deploy({ action: 'inspect', spec: cyclic, modules }),
    ).toMatchObject({
      status: 'incompatible',
      reason: cycle,
    });
    expect((await repo.preflightDeployment(cyclic)).result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'system-spec-invalid',
        message: expect.stringContaining('cycle'),
      },
    });
    expect(readRepoStorage(state.storage)).toEqual(storage);
    expect(await deploy({ action: 'read' })).toEqual(servingBefore);
    // Neither declaration forms a cycle alone. The pending attempt supplies the
    // subscription edge; the next candidate supplies the authored return edge.
    expect(
      await deploy({
        ...begin,
        attemptId: crypto.randomUUID(),
        acceptanceOrder: 2,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
        spec: pendingSpec,
      }),
    ).toMatchObject({ status: 'ready' });
    const withPending = readRepoStorage(state.storage);
    expect(
      await deploy({
        action: 'inspect',
        spec: readFromV2,
        modules: [modules[1], modules[2], v2Module],
      }),
    ).toMatchObject({ status: 'inspected' });
    expect(
      await deploy({
        action: 'inspect',
        spec: readOnly,
        modules: [modules[1], modules[2]],
      }),
    ).toMatchObject({ status: 'incompatible', reason: cycle });
    expect(readRepoStorage(state.storage)).toEqual(withPending);
    expect(await deploy({ action: 'read' })).toEqual(servingBefore);
    expect((await repo.getExecutableOwnerSpec(users)).result).toMatchObject({
      _tag: 'Success',
      success: { hash: serving.hash },
    });
  });
});

it.each(['actorVersion', 'contracts', 'createdAt', 'updatedAt'] as const)(
  'refuses a retained Organization subscription missing %s before changing the serving catalog',
  async field => {
    const catalog = exports.SystemRepo.getByName('system');
    await runInDurableObject(catalog, async (repo, { storage }) => {
      deferCatalogAlarm(storage);
      expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
        'Success',
      );
      const retained = { ...structuredClone(spec) };
      const owner = retained.aggregates.organization;
      const declaration =
        field === 'actorVersion' || field === 'contracts'
          ? owner?.releases[1]?.subscriptions?.memberProfilePublisher
          : owner?.releases[1]?.subscriptions?.memberProfilePublisher?.contracts
              .startSubscription.models.profile?.fields;
      if (!declaration || !Object.hasOwn(declaration, field)) {
        expect.fail(`Missing Organization subscription field ${field}`);
      }
      Reflect.deleteProperty(declaration, field);
      retained.hash = hashSystemSpec(retained);
      storage.sql.exec(
        'INSERT INTO acceptedSystemSpecs (hash, spec, ownerReleases) VALUES (?, ?, ?)',
        retained.hash,
        JSON.stringify(retained),
        '[]',
      );
      const before = readRepoStorage(storage);
      const refusal = {
        _tag: 'Failure',
        failure: {
          code: 'system-spec-invalid',
          message: expect.stringContaining(field),
        },
      };
      expect((await repo.preflightDeployment(candidate)).result).toMatchObject(
        refusal,
      );
      expect(
        (await repo.registerSystemSpec({ spec: candidate })).result,
      ).toMatchObject(refusal);
      expect(readRepoStorage(storage)).toEqual(before);
      expect((await repo.getAcceptedSystemSpec()).result).toEqual({
        _tag: 'Success',
        success: spec,
      });
    });
    const serving = Effect.runSync(AggregateChain.getRepo({ key: acme }));
    expect((await serving.awaitStartup()).result._tag).toBe('Success');
    expect((await catalog.hasAggregate(acme)).result).toEqual({
      _tag: 'Success',
      success: true,
    });
    const chain = Effect.runSync(
      getServiceChain({ key: { systemId, ...users } }),
    );
    const saved = await chain.executeDirectCommand({
      command: {
        ...users,
        origin: 'direct',
        commandName: 'saveProfile',
        contractVersion: 1,
        payload: JSON.stringify({
          userId: 'alice',
          organizationId: 'acme',
          username: 'Alice',
        }),
      },
    });
    expect(saved.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
  },
);
