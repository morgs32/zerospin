import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, assert, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Inspect the hosted catalog and exact release's durable evidence. */
import { aggregateVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { getHostedReleases } from '../../../../packages/system-worker/src/hostedBundleManifest.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import {
  ownerInitializationId,
  ownerStartupCheckpointPrefix,
  selectionReadinessKey,
} from '../../../../packages/system-worker/src/SystemRepo/selectionReadiness.ts';
import {
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
} from '../../../../packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts';
import { rows } from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { exposed as profile } from '../selection/exposedProfileV1.ts';

import type { HostedSelectionAggregateRepo } from './hostedSelectionTestRepo.ts';
import { pinnedOlderConfig, system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      HOSTED_SELECTION_CONSUMER: DurableObjectNamespace<HostedSelectionAggregateRepo>;
    }
  }
}

const organization = {
  aggregateName: 'organization',
  aggregateVersion: 1,
} as const;
const successor = { ...organization, aggregateVersion: 2 } as const;
const users = { serviceName: 'users', serviceVersion: 1 } as const;
const baseline = makeSystemSpec({ system: pinnedOlderConfig().system });
const candidate = makeSystemSpec({ system });
const pins = getHostedReleases(candidate).map((release, index) => ({
  release,
  buildSha256: (index + 1).toString(16).repeat(64),
  installationId: crypto.randomUUID(),
  versionId: `release-${index + 1}`,
  namespaceIds: { Repo: 'owner' },
}));
const catalog = () => exports.SystemRepo.getByName('system');
const deploy = (input: unknown) =>
  catalog().hostedDeployment('selection-hosted-workerd', input);

function manualCatalogAlarm() {
  return runInDurableObject(catalog(), (_, { storage }) => {
    const set = storage.setAlarm.bind(storage);
    // Keep the platform from racing the test's explicit dispatch of the real alarm.
    vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
      set(Date.now() + 60_000),
    );
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

async function verifyHostedRecovery({
  waitForAlarm,
}: {
  waitForAlarm: boolean;
}) {
  await manualCatalogAlarm();
  const systemId = getInstanceSystemId();
  const initial = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  const existingPins = pins.filter(
    ({ release }) =>
      !(
        'aggregateName' in release &&
        release.aggregateName === successor.aggregateName &&
        release.aggregateVersion === successor.aggregateVersion
      ),
  );
  expect(
    await deploy({
      action: 'begin',
      ...initial,
      spec: baseline,
      modules: existingPins.map(({ release, buildSha256 }) => ({
        release,
        buildSha256,
      })),
      expectedServingOrder: 0,
      expectedCatalogOrder: 0,
    }),
  ).toMatchObject({ status: 'ready' });
  expect(
    (
      await catalog().registerAggregate({
        aggregateName: 'organization',
        aggregateId: 'acme',
      })
    ).result._tag,
  ).toBe('Success');
  expect(
    await deploy({ action: 'commit', ...initial, pins: existingPins }),
  ).toMatchObject({ outcome: 'activated' });

  const key = { systemId, ...successor, aggregateId: 'acme' };
  const sourceKey = { systemId, ...users };
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  const source = Effect.runSync(getServiceChain({ key: sourceKey }));
  const publisher = await Effect.runPromise(
    getServiceVersionRepo({ key: sourceKey }),
  );
  const consumer = await Effect.runPromise(getAggregateVersionRepo({ key }));
  const consumerName = Effect.runSync(
    aggregateVersionRepoNameUtils.makeName(key),
  );
  const local = () => env.HOSTED_SELECTION_CONSUMER.getByName(consumerName);
  const api = getNativeSystemApi(systemId);
  const runtime = system.aggregates.organization.releases[2];
  const read = api.executeAggregateQuery({
    ...key,
    query: makeQueryDbVersion(runtime).findMany(profile),
  });
  const write = api.executeSystemAggregateCommand(runtime, {
    aggregateId: key.aggregateId,
    contractName: 'addTeamMember',
    payload: { userId: 'member-after-grant' },
  });
  const assignments = () => rows(chain, 'selectionAssignments');
  const progress = () =>
    runInDurableObject(chain, ({ db, schema }) =>
      db.select().from(schema.commandProgress).get(),
    );
  const evaluated = (aggregateIndex: number) =>
    consumer.readEvaluatedCommand({ aggregateIndex });
  expect(await assignments()).toMatchObject([
    { sourceIndex: 0, destinationIndex: 1 },
  ]);

  const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  expect(
    await deploy({
      action: 'begin',
      ...attempt,
      spec: candidate,
      modules: pins.map(({ release, buildSha256 }) => ({
        release,
        buildSha256,
      })),
      expectedServingOrder: 1,
      expectedCatalogOrder: 1,
    }),
  ).toMatchObject({ status: 'ready' });
  const commit = { action: 'commit', ...attempt, pins };
  const subscriber = getOwnerReleaseBindingName(users);
  const owner = env[subscriber];
  assert(owner);
  const gate = Promise.withResolvers<void>();
  const recovery = Promise.withResolvers<void>();
  let waitingForRequiredUpdate = false;
  let recoveryStarted = false;
  const captured: { id: string; through: number }[] = [];
  const readinessState = () =>
    runInDurableObject(catalog(), (_, { storage: { kv } }) => {
      const pending = kv.get<IOwnerInitialization>(
        PENDING_OWNER_INITIALIZATION,
      );
      return {
        pending,
        releaseGrant: kv.get(selectionReadinessKey(successor)),
        instanceGrant: kv.get(
          selectionReadinessKey(successor, key.aggregateId),
        ),
      };
    });
  const checkpoints = (prefix: string) =>
    runInDurableObject(catalog(), (_, { storage: { kv } }) =>
      Array.from(kv.list({ prefix })),
    );
  const routing = new Proxy(owner, {
    get(binding, name) {
      if (name === 'subscribeServiceSelection') {
        const subscribe: typeof owner.subscribeServiceSelection = async (
          source,
          input,
        ) => {
          if (
            input.initializationId &&
            input.binding.aggregateId === key.aggregateId &&
            !waitingForRequiredUpdate
          ) {
            waitingForRequiredUpdate = true;
            await gate.promise;
          }
          return binding.subscribeServiceSelection(source, input);
        };
        return subscribe;
      }
      if (name === 'catchupServiceSelection') {
        const catchup: typeof owner.catchupServiceSelection = async (
          source,
          input,
          lifetime,
        ) => {
          const result = await binding.catchupServiceSelection(
            source,
            input,
            lifetime,
          );
          if (input.initializationId && result.result._tag === 'Success') {
            captured.push({
              id: input.initializationId,
              through: result.result.success,
            });
            if (captured.length === 2) {
              recoveryStarted = true;
              await recovery.promise;
            }
          }
          return result;
        };
        return catchup;
      }
      const method: unknown = Reflect.get(binding, name);
      return typeof method === 'function'
        ? (...args: unknown[]) => Reflect.apply(method, binding, args)
        : method;
    },
  });
  Reflect.set(env, subscriber, routing);
  try {
    const interrupted = deploy(commit).then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    await expect.poll(() => waitingForRequiredUpdate).toBe(true);
    await local().holdMaterialization([2, 3]);
    expect(
      (
        await source.executeDirectCommand({
          command: {
            ...users,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: '{"organizationId":"acme","suffix":"required"}',
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    gate.resolve();
    expect(await interrupted).toHaveProperty('error');
    const fault = await local().materializationFaultState();
    expect(fault.refused).toContain(2);
    const before = await readinessState();
    assert(before.pending?.hosted);
    expect(before.pending.hosted).toMatchObject({
      ...attempt,
      catalogOrder: 2,
    });
    const checkpointPrefix = ownerStartupCheckpointPrefix(before.pending);
    const originalCheckpoints = await checkpoints(checkpointPrefix);
    expect(originalCheckpoints).toContainEqual([
      checkpointPrefix + JSON.stringify([key.aggregateName, key.aggregateId]),
      null,
    ]);
    expect(captured).toEqual([
      { id: ownerInitializationId(before.pending), through: 1 },
    ]);
    expect(before.releaseGrant).toBe('pending');
    expect(before.instanceGrant).toBeUndefined();
    expect(await assignments()).toMatchObject([
      { sourceIndex: 0, destinationIndex: 1 },
      { sourceIndex: 1, destinationIndex: 2 },
    ]);
    expect(await rows(publisher, 'subscriptions')).toMatchObject([
      { enrolledAt: 0, acknowledgedIndex: 1 },
    ]);
    expect(await rows(publisher, 'pendingChanges')).toEqual([]);
    const refused = { value: { code: 'owner-release-not-ready' } };
    expect(
      Exit.findErrorOption(await Effect.runPromiseExit(read)),
    ).toMatchObject(refused);
    expect(
      Exit.findErrorOption(await Effect.runPromiseExit(write)),
    ).toMatchObject(refused);
    expect(await progress()).toMatchObject({ admittedThroughIndex: 2 });
    expect((await evaluated(2)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });

    expect(
      (
        await source.executeDirectCommand({
          command: {
            ...users,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: '{"organizationId":"acme","suffix":"later"}',
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    await expect
      .poll(assignments)
      .toMatchObject([
        { sourceIndex: 0 },
        { sourceIndex: 1 },
        { sourceIndex: 2, destinationIndex: 3 },
      ]);
    expect((await chain.executeCommandsThrough(3)).result._tag).toBe('Success');
    await expect.poll(() => rows(publisher, 'pendingChanges')).toEqual([]);
    await evictDurableObject(local());
    expect((await local().materializationFaultState()).incarnation).not.toBe(
      fault.incarnation,
    );
    await evictDurableObject(catalog());
    await manualCatalogAlarm();
    expect(await readinessState()).toEqual(before);
    expect(await checkpoints(checkpointPrefix)).toEqual(originalCheckpoints);

    expect(await runDurableObjectAlarm(catalog())).toBe(true);
    await expect.poll(() => recoveryStarted).toBe(true);
    expect(captured).toEqual([captured[0], captured[0]]);
    expect(await readinessState()).toEqual(before);
    expect(await checkpoints(checkpointPrefix)).toEqual(originalCheckpoints);
    const retried = waitForAlarm ? undefined : deploy(commit);
    await local().holdMaterialization([3]);
    recovery.resolve();
    if (waitForAlarm) {
      // Alarm dispatch only launches the background drain. Wait for its
      // durable completion before issuing any competing commit RPC.
      await expect.poll(readinessState).toEqual({
        pending: undefined,
        releaseGrant: 'pending',
        instanceGrant: 'ready',
      });
      expect(await checkpoints(checkpointPrefix)).toEqual([]);
      expect(await deploy({ action: 'read' })).toMatchObject({
        servingOrder: 1,
        catalogOrder: 2,
        servingAttemptId: initial.attemptId,
      });
      expect(await deploy({ action: 'receipt', ...attempt })).toEqual({
        status: 'pending',
      });
      expect((await evaluated(2)).result).toMatchObject({
        _tag: 'Success',
        success: { sourceIndex: 1 },
      });
      expect((await evaluated(3)).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'aggregate-committed-result-missing' },
      });
      expect(
        Exit.findErrorOption(await Effect.runPromiseExit(read)),
      ).toMatchObject(refused);
      expect(
        Exit.findErrorOption(await Effect.runPromiseExit(write)),
      ).toMatchObject(refused);
      expect(await progress()).toMatchObject({ admittedThroughIndex: 3 });
    }
    expect(await (retried ?? deploy(commit))).toMatchObject({
      status: 'complete',
      outcome: 'activated',
      servingOrder: 2,
      servingAttemptId: attempt.attemptId,
    });
    expect(await readinessState()).toEqual({
      pending: undefined,
      releaseGrant: 'ready',
      instanceGrant: 'ready',
    });
    expect(await checkpoints(checkpointPrefix)).toEqual([]);
    expect((await evaluated(2)).result).toMatchObject({
      _tag: 'Success',
      success: { sourceIndex: 1 },
    });
    expect((await evaluated(3)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });
    expect(await Effect.runPromise(read)).toHaveLength(2);
    const authored = Effect.runPromiseExit(write);
    await expect.poll(progress).toMatchObject({
      admittedThroughIndex: 4,
      finalizedThroughIndex: 3,
    });
    expect((await evaluated(4)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });
    expect(Exit.isFailure(await authored)).toBe(true);

    // The admitted command cannot complete until the consumer has committed its
    // preceding subscription update. Resume that prefix before driving position 4.
    await local().holdMaterialization([]);
    expect((await consumer.catchupCommands(3)).result._tag).toBe('Success');
    expect((await evaluated(3)).result).toMatchObject({
      _tag: 'Success',
      success: { sourceIndex: 2 },
    });
    // AggregateChain caches the failed delivery until its one-second retry deadline.
    const wallTime = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => wallTime() + 1_001);
    expect((await chain.executeCommandsThrough(4)).result._tag).toBe('Success');
    expect((await evaluated(4)).result).toMatchObject({
      _tag: 'Success',
      success: { commandName: 'addTeamMember', outcome: { _tag: 'Success' } },
    });
  } finally {
    gate.resolve();
    recovery.resolve();
    Reflect.set(env, subscriber, owner);
  }
}

it.each([
  { schedule: 'overlapping alarm and commit', waitForAlarm: false },
  { schedule: 'alarm completes before commit retry', waitForAlarm: true },
])(
  'Users → Organization retains the hosted obligation across both evictions and activates with an unapplied suffix ($schedule)',
  verifyHostedRecovery,
  30_000,
);
