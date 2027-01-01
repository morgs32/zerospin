import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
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

/* oxlint-disable eslint/no-restricted-imports -- Inspect exact-release evidence and the hosted catalog in the owning System Worker. */
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { getHostedReleases } from '../../../../packages/system-worker/src/hostedBundleManifest.ts';
import { readServiceEnrollment } from '../../../../packages/system-worker/src/ServiceChain/enrollServiceReleases/enrollServiceReleases.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { serviceVersionRepoNameUtils } from '../../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoName.ts';
import { pendingHostedAttemptPrefix } from '../../../../packages/system-worker/src/SystemRepo/hostedPlacement.ts';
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
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import type { HostedSelectionServiceRepo } from '../selection-hosted/hostedSelectionTestRepo.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { profile } from '../selection/profileV1.ts';

import { pinnedOlderConfig, system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      HOSTED_SELECTION_SERVICE_CONSUMER: DurableObjectNamespace<HostedSelectionServiceRepo>;
    }
  }
}

const team = {
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateId: 'acme',
} as const;
const users = { serviceName: 'users', serviceVersion: 1 } as const;
const successor = { ...users, serviceVersion: 2 } as const;
const baseline = makeSystemSpec({ system: pinnedOlderConfig().system });
const candidate = makeSystemSpec({ system });
const catalog = () => exports.SystemRepo.getByName('system');
const deploy = (input: unknown) =>
  catalog().hostedDeployment('selection-hosted-workerd', input);
const missing = {
  _tag: 'Failure',
  failure: { code: 'service-committed-result-missing' },
};
const requiredRows = [
  {
    aggregateId: 'acme',
    resource: { id: 'mem_alicerequired', userId: 'alice' },
  },
  { aggregateId: 'acme', resource: { id: 'mem_bobrequired', userId: 'bob' } },
];
const allRows = [
  { aggregateId: 'acme', resource: { id: 'mem_alicelater', userId: 'alice' } },
  requiredRows[0],
  { aggregateId: 'acme', resource: { id: 'mem_boblater', userId: 'bob' } },
  requiredRows[1],
];

function manualCatalogAlarm() {
  return runInDurableObject(catalog(), (_, { storage }) => {
    const set = storage.setAlarm.bind(storage);
    // Only the test dispatches the alarm; the alarm and its drain are real.
    vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
      set(Date.now() + 60_000),
    );
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it.each([
  { schedule: 'overlapping alarm and commit', waitForAlarm: false },
  { schedule: 'alarm completes before commit retry', waitForAlarm: true },
])(
  'Team → Users retains the original hosted obligation and activates before the later update ($schedule)',
  async ({ waitForAlarm }) => {
    await manualCatalogAlarm();
    const systemId = getInstanceSystemId();
    const pins = getHostedReleases(candidate).map((release, index) => ({
      release,
      buildSha256: (index + 1).toString(16).repeat(64),
      installationId: crypto.randomUUID(),
      versionId: `release-${index + 1}`,
      namespaceIds: { Repo: 'owner' },
    }));
    const incumbentPins = pins.filter(
      ({ release }) =>
        !(
          'serviceVersion' in release &&
          release.serviceName === successor.serviceName &&
          release.serviceVersion === successor.serviceVersion
        ),
    );
    const initial = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
    expect(
      await deploy({
        action: 'begin',
        ...initial,
        spec: baseline,
        modules: incumbentPins.map(({ release, buildSha256 }) => ({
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
          aggregateName: team.aggregateName,
          aggregateId: team.aggregateId,
        })
      ).result._tag,
    ).toBe('Success');
    expect(
      await deploy({ action: 'commit', ...initial, pins: incumbentPins }),
    ).toMatchObject({ outcome: 'activated', servingOrder: 1 });

    const key = { systemId, ...successor };
    const sourceKey = { systemId, ...team };
    const [subscription] = getAggregateSelectionSubscriptions(
      candidate,
      sourceKey,
    );
    assert(subscription);
    expect(subscription).toMatchObject(users);
    const source = Effect.runSync(AggregateChain.getRepo({ key: sourceKey }));
    const chain = Effect.runSync(getServiceChain({ key }));
    const publisher = await Effect.runPromise(
      getAggregateVersionRepo({ key: sourceKey }),
    );
    const incumbent = await Effect.runPromise(
      getServiceVersionRepo({ key: { systemId, ...users } }),
    );
    const consumer = await Effect.runPromise(getServiceVersionRepo({ key }));
    const consumerName = Effect.runSync(
      serviceVersionRepoNameUtils.makeName(key),
    );
    const local = () =>
      env.HOSTED_SELECTION_SERVICE_CONSUMER.getByName(consumerName);
    const api = getNativeSystemApi(systemId);
    const runtime = system.services.users.releases[2];
    const orderBy = { id: 'asc' } as const;
    const query = makeQueryDbVersion(runtime).findMany(membershipV1, {
      orderBy,
    });
    const read = api.executeServiceQuery({ ...key, query });
    const incumbentRead = api.executeServiceQuery({
      ...users,
      query: makeQueryDbVersion(system.services.users.releases[1]).findMany(
        membershipV1,
        { orderBy },
      ),
    });
    const blockedWrite = api.executeServiceCommand(runtime, {
      contractName: 'saveProfiles',
      payload: { organizationId: 'acme', suffix: 'must-not-admit' },
    });
    const assignments = () => rows(chain, 'selectionAssignments');
    const subscriptions = () => rows(publisher, 'subscriptions');
    const pendingChanges = () => rows(publisher, 'pendingChanges');
    const progress = () =>
      runInDurableObject(chain, ({ db, schema }) => ({
        admitted: db.select().from(schema.admissionPosition).get()?.lastIndex,
        finalized: db.select().from(schema.finalizedPosition).get()?.lastIndex,
      }));
    const enrollment = () =>
      runInDurableObject(chain, (_, { storage: { kv } }) =>
        readServiceEnrollment(kv),
      );
    const evaluated = async (serviceIndex: number) =>
      (await consumer.readEvaluatedCommand({ serviceIndex })).result;
    const readinessState = () =>
      runInDurableObject(catalog(), (_, { storage: { kv } }) => ({
        pending: kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION),
        releaseGrant: kv.get(selectionReadinessKey(successor)),
      }));
    const checkpoints = (prefix: string) =>
      runInDurableObject(catalog(), (_, { storage: { kv } }) =>
        Array.from(kv.list({ prefix })),
      );

    const initialAssignments = await assignments();
    expect(initialAssignments).toMatchObject([
      {
        sourceIndex: 0,
        destinationIndex: 1,
        id: expect.stringMatching(/^cmd_/),
      },
    ]);
    const initialSubscriptions = await subscriptions();
    expect(initialSubscriptions).toMatchObject([
      { ...subscription, enrolledAt: 0, acknowledgedIndex: 0 },
    ]);
    expect(await pendingChanges()).toEqual([]);
    expect(await Effect.runPromise(incumbentRead)).toEqual([]);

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
    const ownerBinding = getOwnerReleaseBindingName(team);
    const owner = env[ownerBinding];
    assert(owner);
    const publishRequired = Promise.withResolvers<void>();
    let recoveryStarted = false;
    const resumeRecovery = Promise.withResolvers<void>();
    const captured: { id: string; through: number }[] = [];
    let pausedFirstSubscription = false;
    const routing = new Proxy(owner, {
      get(binding, name) {
        if (name === 'subscribeAggregateSelection') {
          const subscribe: typeof owner.subscribeAggregateSelection = async (
            source,
            input,
          ) => {
            if (
              input.initializationId &&
              source.aggregateId === team.aggregateId &&
              !pausedFirstSubscription
            ) {
              pausedFirstSubscription = true;
              await publishRequired.promise;
            }
            return binding.subscribeAggregateSelection(source, input);
          };
          return subscribe;
        }
        if (name === 'catchupAggregateSelection') {
          const catchup: typeof owner.catchupAggregateSelection = async (
            source,
            input,
            lifetime,
          ) => {
            const reply = await binding.catchupAggregateSelection(
              source,
              input,
              lifetime,
            );
            if (input.initializationId && reply.result._tag === 'Success') {
              captured.push({
                id: input.initializationId,
                through: reply.result.success,
              });
              if (captured.length === 2) {
                recoveryStarted = true;
                await resumeRecovery.promise;
              }
            }
            return reply;
          };
          return catchup;
        }
        const method: unknown = Reflect.get(binding, name);
        return typeof method === 'function'
          ? (...args: unknown[]) => Reflect.apply(method, binding, args)
          : method;
      },
    });
    Reflect.set(env, ownerBinding, routing);
    try {
      const interruption = deploy(commit).then(
        value => ({ value }),
        (error: unknown) => ({ error }),
      );
      // This barrier is after Service startup but before the Team captures a bound.
      await expect.poll(() => pausedFirstSubscription).toBe(true);
      expect(
        (await consumer.getRepoTableRows({ tableName: 'branchImport' })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: {
          rows: [{ acknowledged: true, caughtUpThrough: 1 }],
        },
      });
      expect(
        (await consumer.getRepoTableRows({ tableName: 'materializationHead' }))
          .result,
      ).toMatchObject({
        _tag: 'Success',
        success: { rows: [{ serviceIndex: 1 }] },
      });
      expect(await evaluated(1)).toMatchObject({
        _tag: 'Success',
        success: {
          id: initialAssignments[0]!.id,
          sourceIndex: 0,
          commandName: 'startSubscription',
          payload: { rows: [] },
          outcome: { _tag: 'Success' },
        },
      });
      await local().holdMaterialization([2, 3]);
      expect(
        (
          await source.executeDirectCommand({
            command: {
              ...team,
              origin: 'direct',
              commandName: 'addMembers',
              contractVersion: 1,
              payload: JSON.stringify({ suffix: 'required' }),
            },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      publishRequired.resolve();
      expect(await interruption).toHaveProperty('error');
      const fault = await local().materializationFaultState();
      expect(fault.refused).toContain(2);
      const before = await readinessState();
      assert(before.pending?.hosted);
      expect(before).toMatchObject({
        pending: { hosted: { ...attempt, catalogOrder: 2 } },
        releaseGrant: 'pending',
      });
      const originalEnrollment = await enrollment();
      expect(originalEnrollment).toMatchObject({
        ...attempt,
        catalogOrder: 2,
        releases: [{ version: 1 }, { version: 2, branchFrom: 1 }],
      });
      const prefix = ownerStartupCheckpointPrefix(before.pending);
      const originalCheckpoints = await checkpoints(prefix);
      expect(originalCheckpoints).toEqual(
        expect.arrayContaining([
          [prefix + JSON.stringify(['service', 'users', 2]), true],
          [prefix + JSON.stringify(['team', 'acme']), null],
        ]),
      );
      const obligation = {
        id: ownerInitializationId(before.pending),
        through: 1,
      };
      expect(captured).toEqual([obligation]);
      const requiredAssignments = await assignments();
      expect(requiredAssignments).toMatchObject([
        ...initialAssignments,
        {
          sourceIndex: 1,
          destinationIndex: 2,
          id: expect.stringMatching(/^cmd_/),
        },
      ]);
      expect(await subscriptions()).toMatchObject([
        { ...initialSubscriptions[0], acknowledgedIndex: 1 },
      ]);
      expect(await pendingChanges()).toEqual([]);
      expect(
        (await incumbent.readEvaluatedCommand({ serviceIndex: 2 })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: {
          id: requiredAssignments[1]!.id,
          sourceIndex: 1,
          outcome: { _tag: 'Success' },
        },
      });
      expect(await Effect.runPromise(incumbentRead)).toMatchObject(
        requiredRows,
      );
      const refused = { value: { code: 'owner-release-not-ready' } };
      const progressBeforeRefusal = await progress();
      expect(progressBeforeRefusal).toEqual({ admitted: 2, finalized: 2 });
      expect(
        Exit.findErrorOption(await Effect.runPromiseExit(read)),
      ).toMatchObject(refused);
      expect(
        Exit.findErrorOption(await Effect.runPromiseExit(blockedWrite)),
      ).toMatchObject(refused);
      expect(await progress()).toEqual(progressBeforeRefusal);
      expect(await evaluated(2)).toMatchObject(missing);

      expect(
        (
          await source.executeDirectCommand({
            command: {
              ...team,
              origin: 'direct',
              commandName: 'addMembers',
              contractVersion: 1,
              payload: JSON.stringify({ suffix: 'later' }),
            },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      await expect.poll(assignments).toMatchObject([
        ...requiredAssignments,
        {
          sourceIndex: 2,
          destinationIndex: 3,
          id: expect.stringMatching(/^cmd_/),
        },
      ]);
      expect((await chain.executeCommandsThrough(3)).result._tag).toBe(
        'Success',
      );
      expect(await progress()).toEqual({ admitted: 3, finalized: 3 });
      expect(await evaluated(2)).toMatchObject(missing);
      expect(await evaluated(3)).toMatchObject(missing);
      const laterAssignments = await assignments();
      await expect.poll(pendingChanges).toEqual([]);
      await expect
        .poll(subscriptions)
        .toMatchObject([{ ...initialSubscriptions[0], acknowledgedIndex: 2 }]);
      const laterSubscriptions = await subscriptions();
      // The ordinary replay RPC can advance the incumbent without touching Users V2.
      expect((await incumbent.catchupCommands(3)).result._tag).toBe('Success');
      expect(await Effect.runPromise(incumbentRead)).toMatchObject(allRows);
      expect(await evaluated(3)).toMatchObject(missing);

      await evictDurableObject(local());
      const coldFault = await local().materializationFaultState();
      expect(coldFault.incarnation).not.toBe(fault.incarnation);
      expect(coldFault.held).toEqual([2, 3]);
      await evictDurableObject(catalog());
      await manualCatalogAlarm();
      expect(await readinessState()).toEqual(before);
      expect(await checkpoints(prefix)).toEqual(originalCheckpoints);
      expect(await enrollment()).toEqual(originalEnrollment);
      expect(await assignments()).toEqual(laterAssignments);
      expect(await subscriptions()).toEqual(laterSubscriptions);

      expect(await runDurableObjectAlarm(catalog())).toBe(true);
      await expect.poll(() => recoveryStarted).toBe(true);
      expect(captured).toEqual([obligation, obligation]);
      expect(await readinessState()).toEqual(before);
      expect(await checkpoints(prefix)).toEqual(originalCheckpoints);
      let retried: ReturnType<typeof deploy> | undefined;
      if (!waitForAlarm) {
        let retryAtReadiness = false;
        await runInDurableObject(catalog(), (_, { storage: { kv } }) => {
          const get = kv.get.bind(kv);
          let reads = 0;
          vi.spyOn(kv, 'get').mockImplementation(key => {
            // After preflight, the second read is in the resuming commit path.
            // That path synchronously joins the paused readiness operation.
            if (
              key === pendingHostedAttemptPrefix + attempt.attemptId &&
              ++reads === 2
            ) {
              retryAtReadiness = true;
            }
            return get(key);
          });
        });
        retried = deploy(commit);
        await expect.poll(() => retryAtReadiness).toBe(true);
        expect(await readinessState()).toEqual(before);
      }
      await local().holdMaterialization([3]);
      resumeRecovery.resolve();
      if (waitForAlarm) {
        await expect
          .poll(readinessState)
          .toEqual({ pending: undefined, releaseGrant: 'pending' });
        expect(await checkpoints(prefix)).toEqual([]);
        expect(await deploy({ action: 'read' })).toMatchObject({
          servingOrder: 1,
          catalogOrder: 2,
          servingAttemptId: initial.attemptId,
        });
        expect(await deploy({ action: 'receipt', ...attempt })).toEqual({
          status: 'pending',
        });
        expect(await evaluated(2)).toMatchObject({
          _tag: 'Success',
          success: {
            id: laterAssignments[1]!.id,
            sourceIndex: 1,
            outcome: { _tag: 'Success' },
          },
        });
        expect(await evaluated(3)).toMatchObject(missing);
        expect(
          Exit.findErrorOption(await Effect.runPromiseExit(read)),
        ).toMatchObject(refused);
        expect(
          Exit.findErrorOption(await Effect.runPromiseExit(blockedWrite)),
        ).toMatchObject(refused);
        expect(await progress()).toEqual({ admitted: 3, finalized: 3 });
        expect(await Effect.runPromise(incumbentRead)).toMatchObject(allRows);
      }
      expect(await (retried ?? deploy(commit))).toMatchObject({
        status: 'complete',
        outcome: 'activated',
        servingOrder: 2,
        servingAttemptId: attempt.attemptId,
      });
      expect(captured).toEqual([obligation, obligation]);
      expect(await readinessState()).toEqual({
        pending: undefined,
        releaseGrant: 'ready',
      });
      expect(await checkpoints(prefix)).toEqual([]);
      expect(await evaluated(2)).toMatchObject({
        _tag: 'Success',
        success: {
          id: laterAssignments[1]!.id,
          sourceIndex: 1,
          outcome: { _tag: 'Success' },
        },
      });
      expect(await evaluated(3)).toMatchObject(missing);
      expect(await Effect.runPromise(read)).toMatchObject(requiredRows);
      expect(await evaluated(3)).toMatchObject(missing);

      const payload = {
        organizationId: 'acme-authored',
        suffix: '-after-grant',
      };
      const deliveryTime = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(deliveryTime);
      const authored = Effect.runPromiseExit(
        api.executeServiceCommand(runtime, {
          contractName: 'saveProfiles',
          payload,
        }),
      );
      await expect.poll(progress).toEqual({ admitted: 4, finalized: 3 });
      const admitted = await runInDurableObject(chain, ({ db, schema }) =>
        db
          .select()
          .from(schema.commands)
          .all()
          .find(row => row.serviceIndex === 4),
      );
      expect(admitted).toMatchObject({
        id: expect.stringMatching(/^cmd_/),
        serviceIndex: 4,
        serviceVersion: 2,
        origin: 'direct',
        commandName: 'saveProfiles',
        contractVersion: 1,
        payload: JSON.stringify(payload),
      });
      assert(admitted);
      expect(await evaluated(4)).toMatchObject(missing);
      expect(Exit.isFailure(await authored)).toBe(true);
      expect(await progress()).toEqual({ admitted: 4, finalized: 3 });
      expect((await local().materializationFaultState()).refused).toContain(3);
      expect(await evaluated(3)).toMatchObject(missing);

      await local().holdMaterialization([]);
      expect((await consumer.catchupCommands(3)).result._tag).toBe('Success');
      expect(await evaluated(3)).toMatchObject({
        _tag: 'Success',
        success: {
          id: laterAssignments[2]!.id,
          sourceIndex: 2,
          outcome: { _tag: 'Success' },
        },
      });
      // The fixed clock keeps the original delivery in cooldown until this check.
      expect(await evaluated(4)).toMatchObject(missing);
      expect(await progress()).toEqual({ admitted: 4, finalized: 3 });
      clock.mockReturnValue(deliveryTime + 1_001);
      expect((await chain.executeCommandsThrough(4)).result._tag).toBe(
        'Success',
      );
      expect(await progress()).toEqual({ admitted: 4, finalized: 4 });
      expect(await evaluated(4)).toMatchObject({
        _tag: 'Success',
        success: {
          id: admitted.id,
          serviceIndex: 4,
          origin: 'direct',
          commandName: 'saveProfiles',
          outcome: { _tag: 'Success' },
        },
      });
      expect(await Effect.runPromise(read)).toMatchObject(allRows);
      expect(
        await Effect.runPromise(
          api.executeServiceQuery({
            ...key,
            query: makeQueryDbVersion(runtime).findMany(profile),
          }),
        ),
      ).toMatchObject([
        {
          id: 'pro_alice-after-grant',
          organizationId: payload.organizationId,
          username: 'Alice',
        },
        {
          id: 'pro_bob-after-grant',
          organizationId: payload.organizationId,
          username: 'Bob',
        },
      ]);
      expect(await assignments()).toEqual(laterAssignments);
      expect(await subscriptions()).toEqual(laterSubscriptions);
      expect(await pendingChanges()).toEqual([]);
    } finally {
      publishRequired.resolve();
      resumeRecovery.resolve();
      Reflect.set(env, ownerBinding, owner);
    }
  },
  30_000,
);
