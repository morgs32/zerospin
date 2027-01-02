import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseWorkerName } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeSystem, retired } from '@zerospin/sdk/server';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, assert, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise hosted catalog activation and exact release access. */
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import {
  decodeHostedDeployment,
  hostedDeployment,
} from '../../../../packages/system-worker/src/SystemRepo/hostedDeployment/hostedDeployment.ts';
import { rows } from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
import { deferAlarm } from '../selection/deferAlarm.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { organizationV1 } from './organizationV1.ts';
import { system } from './system.ts';
import { usersV1 } from './usersV1.ts';

const organization = { aggregateName: 'organization', aggregateVersion: 1 };
const users = { serviceName: 'users', serviceVersion: 1 };
const pair = [organization, users];
const pins = pair.map((release, index) => ({
  release,
  buildSha256: index.toString().repeat(64),
  installationId: crypto.randomUUID(),
  versionId: getOwnerReleaseWorkerName('test-system', release),
  namespaceIds: { Repo: 'owner' },
}));
const modules = pins.map(({ release, buildSha256 }) => ({
  release,
  buildSha256,
}));
const systemId = getInstanceSystemId();
const serving = makeSystemSpec({ system });
function successorSpec(markUsers: boolean) {
  return makeSystemSpec({
    system: makeSystem({
      name: system.name,
      aggregates: {
        organization: { releases: { 1: retired(organizationV1) } },
      },
      services: {
        users: { releases: { 1: markUsers ? retired(usersV1) : usersV1 } },
      },
    }),
  });
}
const successor = successorSpec(true);
const credential = 'hosted-reciprocal-retirement';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('closes reciprocal releases together only after successful activation and refuses rollback', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const initial = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  const failed = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  const ready = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
  const rollback = { attemptId: crypto.randomUUID(), acceptanceOrder: 4 };
  const live = () =>
    Promise.all(pair.map(release => catalog.getExecutableOwnerSpec(release)));

  await runInDurableObject(catalog, async (repo, state) => {
    deferAlarm(state.storage);
    const deploy = (input: unknown) => repo.hostedDeployment(credential, input);
    const fixture = {
      db: repo.db,
      kv: state.storage.kv,
      systemId,
      commitWithRecovery: async (persist: () => void) => {
        await state.storage.setAlarm(Date.UTC(2100, 0));
        persist();
      },
    };
    const start = (
      attempt: typeof initial,
      spec: typeof serving,
      servingOrder: number,
      catalogOrder: number,
    ) =>
      deploy({
        action: 'begin',
        ...attempt,
        spec,
        modules,
        expectedServingOrder: servingOrder,
        expectedCatalogOrder: catalogOrder,
      });

    expect(await start(initial, serving, 0, 0)).toEqual({ status: 'ready' });
    expect(
      await hostedDeployment({
        ...fixture,
        command: decodeHostedDeployment({ action: 'commit', ...initial, pins }),
        awaitReadiness: async () => [],
      }),
    ).toMatchObject({ outcome: 'activated', servingOrder: 1 });

    const before = await deploy({ action: 'read' });
    const missing = { ...failed, attemptId: crypto.randomUUID() };
    expect(await start(missing, successorSpec(false), 1, 1)).toMatchObject({
      status: 'incompatible',
      reason: expect.stringContaining(
        'Service users@1 requires Aggregate organization@1 (subscription)',
      ),
    });
    expect(await deploy({ action: 'read' })).toEqual(before);

    expect(await start(failed, successor, 1, 1)).toEqual({ status: 'ready' });
    expect(
      await hostedDeployment({
        ...fixture,
        command: decodeHostedDeployment({ action: 'commit', ...failed, pins }),
        awaitReadiness: async () => ['fixture owner readiness failed'],
      }),
    ).toMatchObject({
      outcome: 'failed',
      reason: 'fixture owner readiness failed',
      servingOrder: 1,
    });
    const installed = await deploy({ action: 'read' });
    expect(installed).toMatchObject({ catalogOrder: 2, servingOrder: 1 });
    expect((await repo.retireReleases(pair)).result).toMatchObject({
      _tag: 'Success',
      success: { status: 'blocked' },
    });
    expect(await start(ready, successor, 1, 2)).toEqual({ status: 'ready' });
  });

  // The accepted catalog now includes the retirement markers, but neither
  // release has lost executable access while the serving selection is unchanged.
  for (const { result } of await live()) {
    expect(result).toMatchObject({
      _tag: 'Success',
      success: expect.objectContaining({ systemName: system.name }),
    });
  }
  const api = getNativeSystemApi(systemId);
  expect(
    await Effect.runPromise(
      api.executeServiceCommand(usersV1, {
        contractName: 'saveProfile',
        payload: { userId: 'alice', organizationId: 'red', username: 'Alice' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(organizationV1, {
        aggregateId: 'red',
        contractName: 'changeDirectory',
        payload: { action: 'create', userId: 'alice' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });

  const red = { ...organization, systemId, aggregateId: 'red' };
  const usersKey = { ...users, systemId };
  const aggregatePublisher = await Effect.runPromise(
    getAggregateVersionRepo({ key: red }),
  );
  const servicePublisher = await Effect.runPromise(
    getServiceVersionRepo({ key: usersKey }),
  );
  const aggregateChain = Effect.runSync(AggregateChain.getRepo({ key: red }));
  const serviceChain = Effect.runSync(getServiceChain({ key: usersKey }));
  await runDurableObjectAlarm(catalog);
  for (const publisher of [aggregatePublisher, servicePublisher]) {
    await expect
      .poll(() => rows(publisher, 'subscriptions'), { timeout: 10_000 })
      .toMatchObject([
        { aggregateId: red.aggregateId, acknowledgedIndex: expect.any(Number) },
      ]);
  }

  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(organizationV1, {
        aggregateId: red.aggregateId,
        contractName: 'changeDirectory',
        payload: { action: 'invite', userId: 'bob' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  await runInDurableObject(aggregateChain, (_, { storage }) => {
    deferAlarm(storage);
  });
  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(organizationV1, {
        aggregateId: red.aggregateId,
        contractName: 'changeDirectory',
        payload: { action: 'accept', userId: 'bob' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(await rows(servicePublisher, 'profile')).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ id: 'pro_bob' })]),
  );

  await runInDurableObject(catalog, async (repo, state) => {
    expect(
      await hostedDeployment({
        db: repo.db,
        kv: state.storage.kv,
        command: decodeHostedDeployment({ action: 'commit', ...ready, pins }),
        systemId,
        commitWithRecovery: async persist => {
          await state.storage.setAlarm(Date.UTC(2100, 0));
          persist();
        },
        awaitReadiness: async () => [],
      }),
    ).toMatchObject({ outcome: 'activated', servingOrder: 3 });
    expect((await repo.retireReleases([...pair].reverse())).result).toEqual({
      _tag: 'Success',
      success: { status: 'retiring', releases: pair },
    });
    expect((await repo.retireReleases([organization])).result).toMatchObject({
      _tag: 'Success',
      success: {
        status: 'blocked',
        blockers: [{ status: 'overlapping-retirement', releases: pair }],
      },
    });
    expect(
      await repo.hostedDeployment(credential, {
        action: 'begin',
        ...rollback,
        spec: serving,
        modules,
        expectedServingOrder: 3,
        expectedCatalogOrder: 3,
      }),
    ).toMatchObject({
      status: 'incompatible',
      reason:
        'Aggregate organization@1.memberProfilePublisher requires retired Service users@1 (subscription).',
    });
  });
  for (const { result } of await live()) {
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'owner-release-retired' },
    });
  }

  await evictDurableObject(catalog);
  expect(
    (await catalog.retireReleases([...pair].reverse())).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { status: 'retiring', releases: pair },
  });
  expect(await runDurableObjectAlarm(catalog)).toBe(true);
  expect(
    (await catalog.reconcileReleaseUse(organization)).result,
  ).toMatchObject({
    _tag: 'Success',
    success: expect.arrayContaining([
      expect.objectContaining({ status: 'active', repoType: 'AggregateChain' }),
    ]),
  });
  for (const publisher of [aggregatePublisher, servicePublisher]) {
    expect(await rows(publisher, 'subscriptions')).toMatchObject([
      { stopSourceIndex: null, endCommandId: null },
    ]);
  }

  await runDurableObjectAlarm(aggregateChain);
  await expect
    .poll(() => rows(servicePublisher, 'profile'), { timeout: 10_000 })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'pro_bob',
          organizationId: 'red',
          username: 'Invited member',
        }),
      ]),
    );
  await expect
    .poll(
      async () => {
        await runDurableObjectAlarm(catalog);
        return (await catalog.retireReleases(pair)).result;
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      _tag: 'Success',
      success: { status: 'retired', releases: pair },
    });

  for (const { publisher, consumer } of [
    { publisher: aggregatePublisher, consumer: serviceChain },
    { publisher: servicePublisher, consumer: aggregateChain },
  ]) {
    const [subscription] = await rows(publisher, 'subscriptions');
    assert(subscription);
    expect(subscription).toMatchObject({
      stopSourceIndex: expect.any(Number),
      endCommandId: expect.stringMatching(/^cmd_/),
    });
    const ends = (await rows(consumer, 'selectionAssignments')).filter(
      assignment => assignment.inputTag === 'End',
    );
    expect(ends).toMatchObject([
      {
        sourceIndex: subscription.stopSourceIndex,
        id: subscription.endCommandId,
      },
    ]);
  }
}, 40_000);

it('keeps a cold history-only reciprocal pair closed throughout activation', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  await runInDurableObject(catalog, async (repo, state) => {
    deferAlarm(state.storage);
    expect(
      await repo.hostedDeployment(credential, {
        action: 'begin',
        ...attempt,
        spec: successor,
        modules,
        expectedServingOrder: 0,
        expectedCatalogOrder: 0,
      }),
    ).toEqual({ status: 'ready' });
    expect(
      await hostedDeployment({
        db: repo.db,
        kv: state.storage.kv,
        command: decodeHostedDeployment({ action: 'commit', ...attempt, pins }),
        systemId,
        commitWithRecovery: async persist => {
          await state.storage.setAlarm(Date.UTC(2100, 0));
          persist();
        },
        awaitReadiness: async () => {
          for (const release of pair) {
            expect(
              (await repo.getExecutableOwnerSpec(release)).result,
            ).toMatchObject({
              _tag: 'Failure',
              failure: { code: 'owner-release-not-ready' },
            });
          }
          return [];
        },
      }),
    ).toMatchObject({ outcome: 'activated', servingOrder: 1 });
  });

  for (const release of pair) {
    expect(
      (await catalog.getExecutableOwnerSpec(release)).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'owner-release-retired' },
    });
  }
  await runDurableObjectAlarm(catalog);
  expect((await catalog.retireReleases(pair)).result).toMatchObject({
    _tag: 'Success',
    success: { status: 'retired', releases: pair },
  });
});
