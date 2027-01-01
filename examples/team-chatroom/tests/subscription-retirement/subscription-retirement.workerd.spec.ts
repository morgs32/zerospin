import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { reset, runInDurableObject } from 'cloudflare:test';
import { env, exports, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the real Workerd catalog and publisher. */
import type { AggregateChain } from '../../../../packages/system-worker/src/AggregateChain/AggregateChain.ts';
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import {
  decodeHostedDeployment,
  hostedDeployment,
} from '../../../../packages/system-worker/src/SystemRepo/hostedDeployment/hostedDeployment.ts';
import { SystemRepo } from '../../../../packages/system-worker/src/SystemRepo/SystemRepo.ts';
import { getInstanceSystemId } from '../../../../packages/system-worker/src/workerConfiguration/getInstanceSystemId.ts';
import { readRepoStorage } from '../../../../packages/system-worker/tests/repo-lifecycle/readRepoStorage.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { profileServiceV2 } from '../selection/profileServiceV2.ts';

import { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: {
        SystemRepo: typeof SystemRepo;
        AggregateChain: typeof AggregateChain;
      };
      durableNamespaces: 'SystemRepo' | 'AggregateChain';
    }
  }
}

const organization = { aggregateName: 'organization', aggregateVersion: 1 };
const branch = { ...organization, aggregateVersion: 2 };
const users = { serviceName: 'users', serviceVersion: 1 };
const systemId = getInstanceSystemId();
const credential = 'hosted-subscription-retirement';
const spec = makeSystemSpec({ system });
const modules = [
  { release: branch, buildSha256: 'd'.repeat(64) },
  { release: users, buildSha256: 'a'.repeat(64) },
  { release: organization, buildSha256: 'b'.repeat(64) },
] as const;
const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
const pins = modules.map(module => ({
  ...module,
  installationId: crypto.randomUUID(),
  versionId: 'v1',
  namespaceIds: { Repo: 'owner' },
}));
const begin = {
  action: 'begin',
  ...attempt,
  spec,
  modules,
  expectedServingOrder: 0,
  expectedCatalogOrder: 0,
};
const commit = { action: 'commit', ...attempt, pins };

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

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

it('keeps Users open before first enrollment when its consumers are omitted', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const publisher = system.services.users.releases[1];
  const services = {
    users: { releases: { 1: publisher, 2: profileServiceV2 } },
  };
  const publisherOnly = makeSystemSpec({
    system: makeSystem({ name: system.name, services, aggregates: {} }),
  });
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferCatalogAlarm(storage);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    for (const consumer of [organization, branch]) {
      expect(
        (await repo.getExecutableOwnerSpec(consumer)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { hash: spec.hash },
      });
    }
    expect(
      (await repo.registerSystemSpec({ spec: publisherOnly })).result._tag,
    ).toBe('Success');
    expect((await repo.getAcceptedSystemSpec()).result).toMatchObject({
      _tag: 'Success',
      success: { hash: publisherOnly.hash, aggregates: {} },
    });
    expect(
      Array.from(storage.kv.list({ prefix: 'pending-selection-enrollment/' })),
    ).toEqual([]);
    expect(
      (
        await repo.hasAggregate({
          aggregateName: 'organization',
          aggregateId: 'acme',
        })
      ).result,
    ).toEqual({
      _tag: 'Success',
      success: false,
    });
    expect(Array.from(storage.kv.list({ prefix: 'releaseUse/' }))).toEqual([]);
    const unpinned = { ...users, serviceVersion: 2 };
    expect((await repo.retireRelease(unpinned)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release: unpinned },
    });
    expect((await repo.retireRelease(users)).result).toEqual({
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
  const api = getNativeSystemApi(systemId);
  const read = api.executeServiceQuery({
    ...users,
    query: makeQueryDbVersion(publisher).findMany(publisher.models.profile),
  });
  expect(await Effect.runPromise(read)).toEqual([]);
  expect(
    await Effect.runPromise(
      api.executeServiceCommand(publisher, {
        contractName: 'saveProfile',
        payload: { userId: 'alice', organizationId: 'acme', username: 'Alice' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(await Effect.runPromise(read)).toMatchObject([{ username: 'Alice' }]);

  for (const release of [branch, organization, users]) {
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
    // Install a reduced baseline without booting the fixture's full-spec owner
    // Worker. Inspection below still uses SystemRepo's real deployment boundary.
    const install = (input: unknown) =>
      hostedDeployment({
        command: decodeHostedDeployment(input),
        db: repo.db,
        kv: state.storage.kv,
        systemId,
        commitWithRecovery: async persist => persist(),
        awaitReadiness: async () => [],
      });
    expect(
      await install({ ...begin, spec: serving, modules: [modules[1]] }),
    ).toMatchObject({ status: 'ready' });
    expect(await install({ ...commit, pins: [pins[1]] })).toMatchObject({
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
