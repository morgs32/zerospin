import { makeServiceSessionDefinition } from '@zerospin/browser';
import {
  makeQueryDbVersion,
  prepareReadQuery,
  type ReadDescription,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { ServiceSocketServerMessageSchema } from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { System } from '@zerospin/core/system/System';
import { prepareSystemAggregateCommand } from '@zerospin/core/utils/getSystemApi/prepareSystemAggregateCommand';
import { prepareSystemServiceCommand } from '@zerospin/core/utils/getSystemApi/prepareSystemServiceCommand';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { aggregateVersionRepoNameUtils } from '@zerospin/system-worker/AggregateVersionRepo/aggregateVersionRepoName';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import { validateServiceSessionLock } from '@zerospin/system-worker/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
/* oxlint-disable eslint/no-restricted-imports -- Exercise the gateway and inspect exact-release evidence in the owning System Worker. */
import { ServiceChain } from '@zerospin/system-worker/ServiceChain/ServiceChain';
import { registeredReleaseUses } from '@zerospin/system-worker/SystemRepo/releaseUse/releaseUse';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { afterEach, assert, expect, vi } from 'vitest';

import { GatewayRequest } from '../../../../packages/system-worker/src/GatewayApi/GatewayRequest.ts';
import { getServiceVersionChain } from '../../../../packages/system-worker/src/ownerOperations/releaseRepoNamespaces.ts';
import { ServiceApi } from '../../../../packages/system-worker/src/ServiceApi/ServiceApi.ts';
import { readServiceEnrollment } from '../../../../packages/system-worker/src/ServiceChain/enrollServiceReleases/enrollServiceReleases.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { serviceVersionRepoNameUtils } from '../../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoName.ts';
import { pendingHostedAttemptPrefix } from '../../../../packages/system-worker/src/SystemRepo/hostedPlacement.ts';
import {
  ownerInitializationId,
  ownerStartupCheckpointPrefix,
  selectionReadinessKey,
} from '../../../../packages/system-worker/src/SystemRepo/selectionReadiness.ts';
import { SystemRepo } from '../../../../packages/system-worker/src/SystemRepo/SystemRepo.ts';
import {
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
} from '../../../../packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts';
import { makeRetirementSpec } from '../../../../packages/system-worker/tests/activateReleaseRetirements.ts';
import { rows } from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
import { testIn } from '../../../../packages/system-worker/tests/workerdProject.ts';
import { makeHostedSelectionPins } from '../selection-hosted/hostedSelectionPins.ts';
import {
  acceptHostedSuccessor,
  acceptInitialHostedCatalog,
  activateHostedRetirement,
  expectHostedRetirementComplete,
  expectHostedRetirementRefusal,
} from '../selection-hosted/hostedSelectionSetup.ts';
import type { HostedSelectionServiceRepo } from '../selection-hosted/hostedSelectionTestRepo.ts';
import { observeSessionSocket } from '../selection-hosted/observeSessionSocket.ts';
import { exposedMembershipV1 } from '../selection-independent/exposedMembershipV1.ts';
import { membershipV1 as ownedMembershipV1 } from '../selection-independent/membershipV1.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { profile } from '../selection/profileV1.ts';

import { pinnedOlderConfig, system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      HOSTED_SELECTION_TEAM_PUBLISHER: DurableObjectNamespace;
      HOSTED_SELECTION_SERVICE_CONSUMER: DurableObjectNamespace<HostedSelectionServiceRepo>;
    }
  }
}

const it = testIn('selection-hosted-service');
const retirementTest = testIn('selection-hosted-service-retirement');

const team = {
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateId: 'acme',
} as const;
const users = { serviceName: 'users', serviceVersion: 1 } as const;
const successor = { ...users, serviceVersion: 2 } as const;
const baseline = makeSystemSpec({ system: pinnedOlderConfig().system });
const candidate = makeSystemSpec({ system });
const pins = makeHostedSelectionPins(candidate);
const incumbentPins = pins.filter(
  ({ release }) =>
    !(
      'serviceVersion' in release &&
      release.serviceName === successor.serviceName &&
      release.serviceVersion === successor.serviceVersion
    ),
);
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

async function authenticateViewer(release: typeof users | typeof successor) {
  const actor =
    system.services.users.releases[release.serviceVersion].actors
      .readinessViewer;
  const actorAddress = {
    ...release,
    actorName: actor.name,
    actorVersion: actor.version,
  };
  const sessionName = 'readinessViewer';
  const definition = makeServiceSessionDefinition({
    ...actorAddress,
    systemName: system.name,
    sessionName,
    identity: actor.authentication.identity,
    models: { profile },
    aggregateModels: { membership: exposedMembershipV1 },
    contracts: actor.contracts,
  });
  const lock = makeServiceSessionLock(definition);
  const access = await new ServiceApi({
    systemName: system.name,
    ...actorAddress,
  }).admit({
    credentials: { token: 'fixture-readiness-token' },
    actorName: actor.name,
    actorVersion: actor.version,
  });
  return {
    access,
    definition,
    sessionRequest: { sessionName, serviceSessionLock: lock },
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

// 1. Serve Users@1 and record its original Team selection.
// 2. Pause successor startup, admit the required update and keep its application pending.
// 3. Publish a later update while Users@2 is still fenced.
// 4. Restart Users@2 and SystemRepo, then recover readiness through the original bound.
// 5. Admit authored work behind the held update and verify its position survives restart.
// 6. Release the materialization barrier and verify ordinary reads and command completion.
it.each([
  { schedule: 'overlapping alarm and commit', waitForAlarm: false },
  { schedule: 'alarm completes before commit retry', waitForAlarm: true },
])(
  'Team → Users retains the original hosted obligation and activates before the later update ($schedule)',
  async ({ waitForAlarm }) => {
    // 1 — Serve Users@1 and record its original Team selection.
    await manualCatalogAlarm();
    const systemId = getInstanceSystemId();
    const initial = await acceptInitialHostedCatalog(
      baseline,
      incumbentPins,
      team.aggregateName,
      [team.aggregateId],
    );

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
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
    assert(zerospinSecretKey);
    const api = await gateway.getSystemApi({
      zerospinSecretKey,
    });
    const runtime = system.services.users.releases[2];
    const incumbentNamed = await gateway.getServiceApi({
      ...users,
      zerospinSecretKey,
    });
    const candidateAddress = { ...successor, zerospinSecretKey };
    const appPins = () =>
      runInDurableObject(catalog(), (_, { storage: { kv } }) =>
        registeredReleaseUses(kv, successor).filter(
          use =>
            use.repoType === 'ServiceVersionRepo' &&
            use.repoName === consumerName,
        ),
      );
    const snapshot = {
      args: [{ nodeId: null }] as [{ nodeId: null }],
      traceContext: null,
    };
    const unavailable = {
      _tag: 'Failure',
      failure: { code: 'session-access-unavailable' },
    };
    const incumbentSession = await authenticateViewer(users).then(viewer =>
      viewer.access.authorize(viewer.sessionRequest),
    );
    expect((await incumbentSession.getSnapshot(snapshot)).result).toMatchObject(
      { _tag: 'Success', success: { serviceIndex: 1 } },
    );
    function observeNamedRegistration() {
      const attempts: unknown[] = [];
      const register = SystemRepo.prototype.registerReleaseUse;
      const registrationSpy = vi
        .spyOn(SystemRepo.prototype, 'registerReleaseUse')
        .mockImplementation(
          async function (this: SystemRepo, registration, hosted) {
            const reply = await register.call(this, registration, hosted);
            if (
              registration.repoType === 'ServiceVersionRepo' &&
              registration.repoName === consumerName
            ) {
              attempts.push({ registration, result: reply.result });
            }
            return reply;
          },
        );
      return { attempts, registrationSpy };
    }
    expect(await incumbentNamed.memberships!('all')).toEqual({
      _tag: 'Success',
      success: [],
    });
    async function queryService<TResult>(
      release: typeof users | typeof successor,
      query: ReadDescription<TResult>,
    ) {
      const read = prepareReadQuery(query);
      const { result } = await api.executeServiceQuery({
        args: [{ ...release, ...read.request }],
        traceContext: null,
      });
      if (result._tag === 'Failure') return result;
      expect(result.success.compilerVersion).toBe(read.compilerVersion);
      expect(result.success.layout).toEqual(read.layout);
      return { _tag: 'Success', rows: read.mapRows(result.success.rows) };
    }
    const orderBy = { id: 'asc' } as const;
    const query = makeQueryDbVersion(runtime).findMany(exposedMembershipV1, {
      orderBy,
    });
    const incumbentQuery = makeQueryDbVersion(
      system.services.users.releases[1],
    ).findMany(exposedMembershipV1, { orderBy });
    const blockedCommand = Effect.runSync(
      prepareSystemServiceCommand(runtime, {
        contractName: 'saveProfiles',
        payload: { organizationId: 'acme', suffix: 'must-not-admit' },
      }),
    );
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
      {
        ...subscription,
        enrolledAt: 0,
        acknowledgedIndex: 0,
        acknowledgedCommandId: initialAssignments[0]!.id,
        destinationIndex: initialAssignments[0]!.destinationIndex,
        startCommandId: initialAssignments[0]!.id,
      },
    ]);
    expect(await pendingChanges()).toEqual([]);
    expect(await queryService(users, incumbentQuery)).toEqual({
      _tag: 'Success',
      rows: [],
    });

    // 2 — Pause successor startup, admit the required update and keep its application pending.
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
        {
          ...initialSubscriptions[0],
          acknowledgedIndex: 1,
          acknowledgedCommandId: requiredAssignments[1]!.id,
          destinationIndex: requiredAssignments[1]!.destinationIndex,
        },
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
      expect(await queryService(users, incumbentQuery)).toMatchObject({
        _tag: 'Success',
        rows: requiredRows,
      });
      const refused = {
        _tag: 'Failure',
        failure: { code: 'owner-release-not-ready' },
      };
      expect(await queryService(successor, query)).toMatchObject(refused);
      const pendingSession = await authenticateViewer(successor).then(viewer =>
        viewer.access.authorize(viewer.sessionRequest),
      );
      expect((await pendingSession.getSnapshot(snapshot)).result).toMatchObject(
        unavailable,
      );
      await expect(gateway.getServiceApi(candidateAddress)).rejects.toThrow(
        'owner-release-not-ready',
      );
      const { attempts, registrationSpy } = observeNamedRegistration();
      try {
        await expect(
          async () => await consumer.readReleaseApi('memberships', 'all'),
        ).rejects.toThrow('owner-release-not-ready');
      } finally {
        registrationSpy.mockRestore();
      }
      expect(attempts).toMatchObject([
        {
          registration: {
            release: successor,
            repoType: 'ServiceVersionRepo',
            repoName: consumerName,
            durableObjectId: local().id.toString(),
          },
          result: {
            _tag: 'Failure',
            failure: { code: 'owner-release-not-ready' },
          },
        },
      ]);
      expect(await appPins()).toEqual([]);
      expect(await incumbentNamed.memberships!('all')).toMatchObject({
        _tag: 'Success',
        success: requiredRows,
      });
      const progressBeforeRefusal = await progress();
      expect(progressBeforeRefusal).toEqual({ admitted: 2, finalized: 2 });
      expect(
        (
          await api.executeServiceCommand({
            args: [{ command: blockedCommand }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject(refused);
      expect(await progress()).toEqual(progressBeforeRefusal);
      expect(await evaluated(2)).toMatchObject(missing);

      // 3 — Publish a later update while Users@2 is still fenced.
      const laterCommand = Effect.runSync(
        prepareSystemAggregateCommand(system.aggregates.team.releases[2], {
          aggregateId: team.aggregateId,
          contractName: 'addMembers',
          payload: { suffix: 'later' },
        }),
      );
      expect(
        (
          await api.executeSystemAggregateCommand({
            args: [{ command: laterCommand }],
            traceContext: null,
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
      await expect.poll(subscriptions).toMatchObject([
        {
          ...initialSubscriptions[0],
          acknowledgedIndex: 2,
          acknowledgedCommandId: laterAssignments[2]!.id,
          destinationIndex: laterAssignments[2]!.destinationIndex,
        },
      ]);
      const laterSubscriptions = await subscriptions();
      // The ordinary replay RPC can advance the incumbent without touching Users V2.
      expect((await incumbent.catchupCommands(3)).result._tag).toBe('Success');
      expect(await queryService(users, incumbentQuery)).toMatchObject({
        _tag: 'Success',
        rows: allRows,
      });
      expect(await evaluated(3)).toMatchObject(missing);

      // 4 — Restart Users@2 and SystemRepo, then recover readiness through the original bound.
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
          vi.spyOn(kv, 'get').mockImplementation(key => {
            // After storage preflight, the resumed commit reads its attempt
            // and synchronously joins the paused readiness operation.
            if (key === pendingHostedAttemptPrefix + attempt.attemptId) {
              retryAtReadiness = true;
            }
            return get(key);
          });
        });
        retried = deploy(commit);
        await expect
          .poll(() => retryAtReadiness, { timeout: 8_000 })
          .toBe(true);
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
        expect(await queryService(successor, query)).toMatchObject(refused);
        await expect(gateway.getServiceApi(candidateAddress)).rejects.toThrow(
          'owner-release-not-ready',
        );
        const { attempts, registrationSpy } = observeNamedRegistration();
        try {
          await expect(
            async () => await consumer.readReleaseApi('memberships', 'all'),
          ).rejects.toThrow('owner-release-not-ready');
        } finally {
          registrationSpy.mockRestore();
        }
        expect(attempts).toMatchObject([
          {
            registration: {
              release: successor,
              repoType: 'ServiceVersionRepo',
              repoName: consumerName,
              durableObjectId: local().id.toString(),
            },
            result: {
              _tag: 'Failure',
              failure: { code: 'owner-release-not-ready' },
            },
          },
        ]);
        expect(await appPins()).toEqual([]);
        expect(await incumbentNamed.memberships!('all')).toMatchObject({
          _tag: 'Success',
          success: allRows,
        });
        const beforeAlarmRefusal = await progress();
        expect(beforeAlarmRefusal).toEqual({ admitted: 3, finalized: 3 });
        expect(
          (
            await api.executeServiceCommand({
              args: [{ command: blockedCommand }],
              traceContext: null,
            })
          ).result,
        ).toMatchObject(refused);
        expect(await progress()).toEqual(beforeAlarmRefusal);
        expect(await queryService(users, incumbentQuery)).toMatchObject({
          _tag: 'Success',
          rows: allRows,
        });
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
      expect(await queryService(successor, query)).toMatchObject({
        _tag: 'Success',
        rows: requiredRows,
      });
      const candidateNamed = await gateway.getServiceApi(candidateAddress);
      const namedPins: ReturnType<typeof registeredReleaseUses> = [];
      await runInDurableObject(catalog(), (_, { storage: { kv } }) => {
        const put = kv.put.bind(kv);
        vi.spyOn(kv, 'put').mockImplementation((key, value) => {
          put(key, value);
          if (key.startsWith('releaseUse/')) {
            namedPins.push(
              ...registeredReleaseUses(kv, successor).filter(
                use =>
                  use.repoType === 'ServiceVersionRepo' &&
                  use.repoName === consumerName,
              ),
            );
          }
        });
      });
      expect(await candidateNamed.memberships!('all')).toMatchObject({
        _tag: 'Success',
        success: requiredRows,
      });
      expect(await consumer.readReleaseApi('memberships', 'all')).toMatchObject(
        { _tag: 'Success', success: requiredRows },
      );
      const pin = {
        release: successor,
        repoType: 'ServiceVersionRepo',
        repoName: consumerName,
        durableObjectId: local().id.toString(),
      };
      expect(namedPins).toMatchObject([pin, pin]);
      expect(namedPins[0]?.registrationId).not.toBe(
        namedPins[1]?.registrationId,
      );
      expect(await appPins()).toEqual([]);
      expect(await queryService(users, incumbentQuery)).toMatchObject({
        _tag: 'Success',
        rows: allRows,
      });
      expect(await evaluated(3)).toMatchObject(missing);

      // 5 — Admit authored work behind the held update and verify its position survives restart.
      const payload = {
        organizationId: 'acme-authored',
        suffix: '-after-grant',
      };
      const deliveryTime = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(deliveryTime);
      const command = Effect.runSync(
        prepareSystemServiceCommand(runtime, {
          contractName: 'saveProfiles',
          payload,
        }),
      );
      const authored = api
        .executeServiceCommand({
          args: [{ command }],
          traceContext: null,
        })
        .then(
          ({ result }) => result,
          (error: unknown) => ({ _tag: 'InvocationRejected' as const, error }),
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
      expect(await authored).toMatchObject({
        _tag: 'InvocationRejected',
        error: {
          message: expect.stringContaining('insert into "materializationHead"'),
        },
      });
      expect(await progress()).toEqual({ admitted: 4, finalized: 3 });
      expect((await local().materializationFaultState()).refused).toContain(3);
      expect(await evaluated(3)).toMatchObject(missing);

      const previousIncarnation = (await local().materializationFaultState())
        .incarnation;
      await evictDurableObject(local());
      const cold = await local().materializationFaultState();
      expect(cold.incarnation).not.toBe(previousIncarnation);

      expect(cold.prepared).toBe(false);
      await local().pauseReplayReply(3);
      let preparedAtRegistration: boolean | undefined;
      const registerUse = SystemRepo.prototype.registerReleaseUse;
      const observeRegistration = vi
        .spyOn(SystemRepo.prototype, 'registerReleaseUse')
        .mockImplementation(
          async function (this: SystemRepo, registration, hosted) {
            if (
              registration.repoType === pin.repoType &&
              registration.repoName === pin.repoName
            ) {
              preparedAtRegistration = (
                await local().materializationFaultState()
              ).prepared;
            }
            return registerUse.call(this, registration, hosted);
          },
        );
      const viewer = await authenticateViewer(successor);
      const heldAdmission = viewer.access.authorize(viewer.sessionRequest);
      try {
        await expect
          .poll(
            async () =>
              (await local().materializationFaultState()).replayReplyHeld,
          )
          .toBe(true);
        expect(preparedAtRegistration).toBe(true);
        const activePins = await appPins();
        expect(activePins).toMatchObject([pin]);
        const [activePin] = activePins;
        assert(activePin);
        expect(
          await local().inspectPinnedReads(activePin.registrationId),
        ).toMatchObject({
          result: {
            _tag: 'Success',
            success: {
              durableObjectId: pin.durableObjectId,
              reads: [{ method: 'authorizeServiceSession', count: 1 }],
            },
          },
        });
      } finally {
        observeRegistration.mockRestore();
        await local().resumeReplayReply();
        await heldAdmission;
      }
      const refusedSession = await heldAdmission;
      expect((await refusedSession.getSnapshot(snapshot)).result).toMatchObject(
        unavailable,
      );
      expect((await local().materializationFaultState()).refused).toEqual([3]);
      expect(await appPins()).toEqual([]);
      expect(
        (
          await refusedSession.createWebSocketTicket({
            args: [{ serviceVersion: successor.serviceVersion }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject(unavailable);
      expect(
        await runInDurableObject(catalog(), ({ db, schema }) =>
          db.select().from(schema.sessionWebSocketTickets).all(),
        ),
      ).toEqual([]);
      expect(await appPins()).toEqual([]);
      expect(await progress()).toEqual({ admitted: 4, finalized: 3 });

      // 6 — Release the materialization barrier and verify ordinary reads and command completion.
      await local().holdMaterialization([]);
      const retainedSession = await viewer.access.authorize(
        viewer.sessionRequest,
      );
      expect(
        (await retainedSession.getSnapshot(snapshot)).result,
      ).toMatchObject({ _tag: 'Success', success: { serviceIndex: 3 } });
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
      const authoredRows = await runInDurableObject(chain, ({ db, schema }) =>
        db
          .select()
          .from(schema.commands)
          .all()
          .filter(row => row.id === admitted.id),
      );
      expect(authoredRows).toMatchObject([
        {
          id: admitted.id,
          serviceIndex: 4,
          serviceVersion: admitted.serviceVersion,
          origin: admitted.origin,
          commandName: admitted.commandName,
          contractVersion: admitted.contractVersion,
          payload: admitted.payload,
        },
      ]);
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
      expect(await queryService(successor, query)).toMatchObject({
        _tag: 'Success',
        rows: allRows,
      });
      expect(await candidateNamed.memberships!('all')).toMatchObject({
        _tag: 'Success',
        success: allRows,
      });
      expect(
        (await retainedSession.getSnapshot(snapshot)).result,
      ).toMatchObject({ _tag: 'Success', success: { serviceIndex: 4 } });
      expect(await consumer.readReleaseApi('memberships', 'all')).toMatchObject(
        { _tag: 'Success', success: allRows },
      );
      expect(await appPins()).toEqual([]);
      expect(
        await queryService(
          successor,
          makeQueryDbVersion(runtime).findMany(profile),
        ),
      ).toMatchObject({
        _tag: 'Success',
        rows: [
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
        ],
      });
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

// 1. Accept both releases and establish a connected checkpoint.
// 2. Hold the next subscription update and check the retained Session.
// 3. Resume the Session and verify that a private command cannot append.
it('withholds a retained Users Session during a post-grant Team update', async () => {
  // 1 — Accept both releases and establish a connected checkpoint.
  await manualCatalogAlarm();
  await acceptInitialHostedCatalog(
    baseline,
    incumbentPins,
    team.aggregateName,
    [team.aggregateId],
  );
  await acceptHostedSuccessor(candidate, pins);
  const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
  assert(zerospinSecretKey);
  const gateway = new GatewayApi(
    Layer.succeed(GatewayRequest, { signal: undefined }),
  );
  const api = await gateway.getSystemApi({ zerospinSecretKey });
  const key = { systemId: getInstanceSystemId(), ...successor };
  const chain = Effect.runSync(getServiceChain({ key }));
  const consumer = await Effect.runPromise(getServiceVersionRepo({ key }));
  const local = env.HOSTED_SELECTION_SERVICE_CONSUMER.getByName(
    Effect.runSync(serviceVersionRepoNameUtils.makeName(key)),
  );
  for (const suffix of ['one', 'two', 'three']) {
    const command = Effect.runSync(
      prepareSystemAggregateCommand(system.aggregates.team.releases[2], {
        aggregateId: team.aggregateId,
        contractName: 'addMembers',
        payload: { suffix },
      }),
    );
    expect(
      (
        await api.executeSystemAggregateCommand({
          args: [{ command }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  }
  await expect.poll(() => rows(chain, 'selectionAssignments')).toHaveLength(4);
  expect((await chain.executeCommandsThrough(4)).result._tag).toBe('Success');
  const viewer = await authenticateViewer(successor);
  const session = await viewer.access.authorize(viewer.sessionRequest);
  const snapshot = {
    args: [{ nodeId: 'node_readiness_viewer' }] as [{ nodeId: string }],
    traceContext: null,
  };
  // Open the retained socket only after enrollment has published the starting view.
  await expect
    .poll(async () => (await session.getSnapshot(snapshot)).result, {
      timeout: 10_000,
    })
    .toMatchObject({
      _tag: 'Success',
      success: {
        serviceIndex: 4,
        claims: { identity: { userId: 'fixture-reader' } },
      },
    });
  const resume = JSON.stringify({
    type: 'resume',
    nodeId: snapshot.args[0].nodeId,
  });

  const ticketRequest = {
    args: [{ serviceVersion: 2 }] as [{ serviceVersion: number }],
    traceContext: null,
  };
  const upgradeRequest = (ticket: string) =>
    new Request(`https://system/ws-service-session-commands?ticket=${ticket}`, {
      headers: { Upgrade: 'websocket' },
    });
  const decodeFrame = Schema.decodeUnknownSync(
    Schema.fromJsonString(ServiceSocketServerMessageSchema),
    { onExcessProperty: 'error' },
  );

  const { result: retainedTicket } =
    await session.createWebSocketTicket(ticketRequest);
  assert(
    retainedTicket._tag === 'Success',
    retainedTicket._tag === 'Failure' ? retainedTicket.failure.code : undefined,
  );
  const retainedUpgrade = await catalog().fetch(
    upgradeRequest(retainedTicket.success.ticket),
  );
  expect(retainedUpgrade.status).toBe(101);
  using retainedSocket = observeSessionSocket(retainedUpgrade, decodeFrame);
  await expect.poll(() => retainedSocket.frames.at(-1)?.type).toBe('ready');
  retainedSocket.socket.send(resume);
  await expect
    .poll(() => retainedSocket.frames.at(-1))
    .toMatchObject({
      type: 'recovery-required',
      serviceIndex: 4,
    });
  retainedSocket.socket.send(
    JSON.stringify({
      type: 'readResourceChanges',
      request: { afterIndex: null },
    }),
  );
  await expect
    .poll(() => retainedSocket.frames.at(-1))
    .toMatchObject({
      type: 'resourcePage',
      page: { cursor: null, checkpoint: { serviceIndex: 4 } },
    });
  const initial = retainedSocket.frames.at(-1);
  assert(initial?.type === 'resourcePage' && initial.page.checkpoint);
  const incremental = JSON.stringify({
    type: 'readResourceChanges',
    request: {
      afterIndex: initial.page.checkpoint.serviceIndex,
      dispositionChainHash: initial.page.checkpoint.dispositionChainHash,
      view: initial.page.view,
    },
  });
  const readyFrames = retainedSocket.frames.slice();

  // 2 — Hold the next subscription update and check the retained Session.
  await local.holdMaterialization([5]);
  const command = Effect.runSync(
    prepareSystemAggregateCommand(system.aggregates.team.releases[2], {
      aggregateId: team.aggregateId,
      contractName: 'addMembers',
      payload: { suffix: 'session-refresh' },
    }),
  );
  expect(
    (
      await api.executeSystemAggregateCommand({
        args: [{ command }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  await expect
    .poll(() => rows(chain, 'selectionAssignments'))
    .toContainEqual(
      expect.objectContaining({ sourceIndex: 4, destinationIndex: 5 }),
    );
  expect((await chain.executeCommandsThrough(5)).result._tag).toBe('Success');
  retainedSocket.socket.send(incremental);
  await expect
    .poll(() => retainedSocket.closed)
    .toEqual([{ code: 1011, reason: 'session-access-unavailable' }]);
  expect(retainedSocket.frames).toEqual(readyFrames);
  const unavailable = {
    _tag: 'Failure',
    failure: { code: 'session-access-unavailable' },
  };
  expect((await session.getSnapshot(snapshot)).result).toMatchObject(
    unavailable,
  );
  expect(
    (
      await session.createWebSocketTicket({
        args: [{ serviceVersion: 2 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject(unavailable);
  const held = await local.materializationFaultState();
  expect(held.refused).toContain(5);
  expect(
    (await consumer.readEvaluatedCommand({ serviceIndex: 5 })).result,
  ).toMatchObject(missing);
  const fencing = () =>
    runInDurableObject(catalog(), ({ db, schema }, { storage: { kv } }) => ({
      pins: registeredReleaseUses(kv, successor).filter(
        use => use.repoType === 'ServiceVersionRepo',
      ),
      tickets: db.select().from(schema.sessionWebSocketTickets).all(),
    }));
  expect(await fencing()).toEqual({ pins: [], tickets: [] });

  // 3 — Resume the Session and verify that a private command cannot append.
  await local.holdMaterialization([]);
  await expect
    .poll(async () => (await session.getSnapshot(snapshot)).result, {
      timeout: 10_000,
    })
    .toMatchObject({
      _tag: 'Success',
      success: {
        serviceIndex: 5,
        claims: { identity: { userId: 'fixture-reader' } },
      },
    });
  const { result: recoveredTicket } =
    await session.createWebSocketTicket(ticketRequest);
  assert(
    recoveredTicket._tag === 'Success',
    recoveredTicket._tag === 'Failure'
      ? recoveredTicket.failure.code
      : undefined,
  );
  const recoveredUpgrade = await catalog().fetch(
    upgradeRequest(recoveredTicket.success.ticket),
  );
  expect(recoveredUpgrade.status).toBe(101);
  using recoveredSocket = observeSessionSocket(recoveredUpgrade, decodeFrame);
  await expect.poll(() => recoveredSocket.frames.at(-1)?.type).toBe('ready');
  recoveredSocket.socket.send(resume);
  await expect
    .poll(() => recoveredSocket.frames.at(-1))
    .toMatchObject({
      type: 'recovery-required',
      serviceIndex: 5,
    });
  recoveredSocket.socket.send(incremental);
  await expect
    .poll(() => recoveredSocket.frames.at(-1))
    .toMatchObject({
      type: 'resourcePage',
      page: {
        cursor: null,
        rows: ['alice', 'bob'].map(userId => ({
          modelName: 'membership',
          deleted: false,
          lastIndex: 5,
          resource: expect.stringContaining(`"userId":"${userId}"`),
        })),
        checkpoint: { serviceIndex: 5 },
      },
    });
  expect(JSON.stringify(recoveredSocket.frames.at(-1))).not.toContain(
    'internalNote',
  );
  const { result: freshCheckpoint } = await session.getSnapshot(snapshot);
  assert(freshCheckpoint._tag === 'Success');
  expect(recoveredSocket.frames.at(-1)).toMatchObject({
    page: {
      checkpoint: {
        dispositionChainHash: freshCheckpoint.success.dispositionChainHash,
      },
    },
  });
  expect(viewer.sessionRequest.serviceSessionLock.contracts).toEqual({});
  expect(freshCheckpoint.success).toMatchObject({
    actorName: 'readinessViewer',
    actorVersion: 1,
    sessionName: viewer.sessionRequest.sessionName,
    claims: { identity: { userId: 'fixture-reader' } },
  });
  recoveredSocket.socket.send(
    JSON.stringify({
      type: 'pushServiceCommand',
      command: {
        ...successor,
        actorName: freshCheckpoint.success.actorName,
        actorVersion: freshCheckpoint.success.actorVersion,
        claims: freshCheckpoint.success.claims,
        sessionName: freshCheckpoint.success.sessionName,
        nodeId: snapshot.args[0].nodeId,
        sessionId: 'sesn_readiness_viewer',
        sessionIndex: 1,
        pushIndex: 1,
        commandName: 'endSubscription',
        contractVersion: 1,
        payload: JSON.stringify({
          subscription: 'directoryPublisher',
          sourceAggregateId: team.aggregateId,
        }),
      },
    }),
  );
  await expect
    .poll(() => recoveredSocket.frames.at(-1))
    .toMatchObject({
      type: 'serviceCommandAdmissionFailed',
      pushIndex: 1,
      failure: { code: 'service-command-capability-mismatch' },
    });
  expect((await chain.getServiceCommand({ serviceIndex: 6 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect((await session.getSnapshot(snapshot)).result).toEqual(freshCheckpoint);
  expect(await fencing()).toEqual({ pins: [], tickets: [] });
}, 30_000);

// 1. Establish the predecessor evaluation through position 79.
// 2. Branch at 79 and apply the next update at 80.
// 3. Refuse the private command and admit authored work at 81.
it('branches Users through its evaluation at 79 and applies the next Team update at 80', async () => {
  // 1 — Establish the predecessor evaluation through position 79.
  await acceptInitialHostedCatalog(
    baseline,
    incumbentPins,
    team.aggregateName,
    [team.aggregateId],
  );
  const systemId = getInstanceSystemId();
  const key = { systemId, ...users };
  const chain = Effect.runSync(getServiceChain({ key }));
  const source = Effect.runSync(
    AggregateChain.getRepo({ key: { systemId, ...team } }),
  );
  const predecessor = await Effect.runPromise(getServiceVersionRepo({ key }));

  // Fill the gap between the empty start at 1 and the Team update at 79.
  for (let index = 2; index < 79; index++) {
    expect(
      (
        await chain.executeDirectCommand({
          command: {
            ...users,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: JSON.stringify({
              organizationId: 'acme',
              suffix: String(index),
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  }
  expect(
    (
      await source.executeDirectCommand({
        command: {
          ...team,
          origin: 'direct',
          commandName: 'addMembers',
          contractVersion: 1,
          payload: '{"suffix":"79"}',
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  await expect
    .poll(async () => (await rows(chain, 'selectionAssignments')).at(-1))
    .toMatchObject({ sourceIndex: 1, destinationIndex: 79 });
  expect((await chain.executeCommandsThrough(79)).result._tag).toBe('Success');
  expect((await predecessor.catchupCommands(79)).result._tag).toBe('Success');
  const boundary = await predecessor.readEvaluatedCommand({ serviceIndex: 79 });
  expect(boundary.result).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'applySubscriptionDelta',
      serviceIndex: 79,
      operations: [{ operationName: 'create' }, { operationName: 'create' }],
    },
  });

  // 2 — Branch at 79 and apply the next update at 80.
  await acceptHostedSuccessor(candidate, pins);
  const branchKey = { ...key, ...successor };
  const branch = await Effect.runPromise(
    getServiceVersionRepo({ key: branchKey }),
  );
  const history = await Effect.runPromise(
    getServiceVersionChain({ key: branchKey }),
  );
  expect(
    (await history.getRepoTableRows({ tableName: 'branchPoint' })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ predecessorVersion: 1, caughtUpThrough: 79 }] },
  });
  expect(
    (await history.getRepoTableRows({ tableName: 'archives' })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ firstServiceIndex: 80 }] },
  });
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 79 })).result,
  ).toEqual(boundary.result);
  expect(
    (await branch.getRepoTableRows({ tableName: 'branchImport' })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ acknowledged: true, caughtUpThrough: 79 }] },
  });
  expect(
    (await branch.readEvaluatedCommand({ serviceIndex: 79 })).result,
  ).toEqual(boundary.result);
  const inherited = await branch.getRepoTableRows({ tableName: 'membership' });
  expect(inherited.result).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ userId: 'alice' }, { userId: 'bob' }] },
  });
  expect(inherited.result).toEqual(
    (await predecessor.getRepoTableRows({ tableName: 'membership' })).result,
  );
  expect(
    (await branch.readEvaluatedCommand({ serviceIndex: 80 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-committed-result-missing' },
  });

  expect(
    (
      await source.executeDirectCommand({
        command: {
          ...team,
          origin: 'direct',
          commandName: 'addMembers',
          contractVersion: 1,
          payload: '{"suffix":"80"}',
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  await expect
    .poll(async () => (await rows(chain, 'selectionAssignments')).at(-1))
    .toMatchObject({ sourceIndex: 2, destinationIndex: 80 });
  expect((await chain.executeCommandsThrough(80)).result._tag).toBe('Success');
  expect((await branch.catchupCommands(80)).result._tag).toBe('Success');
  expect(
    (await branch.readEvaluatedCommand({ serviceIndex: 80 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'applySubscriptionDelta',
      serviceIndex: 80,
      operations: [{ operationName: 'create' }, { operationName: 'create' }],
    },
  });
  const { result: resources } = await branch.getRepoTableRows({
    tableName: 'membership',
  });
  assert(resources._tag === 'Success');
  expect(resources.success.rows.map(row => row.id).toSorted()).toEqual([
    'mem_4:acme:mem_alice79',
    'mem_4:acme:mem_alice80',
    'mem_4:acme:mem_bob79',
    'mem_4:acme:mem_bob80',
  ]);
  expect(
    (await branch.readEvaluatedCommand({ serviceIndex: 79 })).result,
  ).toEqual(boundary.result);

  // 3 — Refuse the private command and admit authored work at 81.
  const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
  assert(zerospinSecretKey);
  const gateway = new GatewayApi(
    Layer.succeed(GatewayRequest, { signal: undefined }),
  );
  const api = await gateway.getSystemApi({ zerospinSecretKey });
  const named = await gateway.getServiceApi({
    ...successor,
    zerospinSecretKey,
  });
  const before = await named.memberships!('all');
  expect(before).toMatchObject({
    _tag: 'Success',
    success: expect.arrayContaining([
      expect.objectContaining({
        aggregateId: team.aggregateId,
        resource: expect.objectContaining({ id: 'mem_alice79' }),
      }),
    ]),
  });
  expect(
    (
      await api.executeServiceCommand({
        args: [
          {
            command: {
              ...successor,
              origin: 'direct',
              commandName: 'endSubscription',
              contractVersion: 1,
              payload: JSON.stringify({
                subscription: 'directoryPublisher',
                sourceAggregateId: team.aggregateId,
              }),
            },
          },
        ],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-contract-unavailable' },
  });
  expect((await chain.getServiceCommand({ serviceIndex: 81 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect(await named.memberships!('all')).toEqual(before);
  const authored = Effect.runSync(
    prepareSystemServiceCommand(system.services.users.releases[2], {
      contractName: 'saveProfiles',
      payload: { organizationId: team.aggregateId, suffix: 'after-refusal' },
    }),
  );
  expect(
    (
      await api.executeServiceCommand({
        args: [{ command: authored }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  expect(
    (await chain.getServiceCommand({ serviceIndex: 81 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      origin: 'direct',
      commandName: 'saveProfiles',
      serviceVersion: 2,
    },
  });
}, 60_000);

// 1. Establish both Team scopes and retain authorized Users@1 callers.
// 2. Delay the original End or lose its committed reply and verify the retirement fence.
// 3. Attempt successor activation while the stop is pending.
// 4. Recover the End after publisher eviction, restart SystemRepo and retry activation.
// 5. Check the original reply, scoped history and subsequent Team updates after reopening.
retirementTest.each(['delayed-request', 'lost-reply'] as const)(
  'recovers stopped Team selections before activating the next Users release (%s)',
  async fault => {
    // 1 — Establish both Team scopes and retain authorized Users@1 callers.
    await manualCatalogAlarm();
    const blue = { ...team, aggregateId: 'blue' };
    const systemId = getInstanceSystemId();
    await acceptInitialHostedCatalog(
      baseline,
      incumbentPins,
      team.aggregateName,
      [team.aggregateId, blue.aggregateId],
    );
    const chain = Effect.runSync(
      getServiceChain({ key: { systemId, ...users } }),
    );
    const sourceKey = { systemId, ...team };
    const publisher = await Effect.runPromise(
      getAggregateVersionRepo({ key: sourceKey }),
    );
    const bluePublisher = await Effect.runPromise(
      getAggregateVersionRepo({ key: { systemId, ...blue } }),
    );
    const publisherName = Effect.runSync(
      aggregateVersionRepoNameUtils.makeName(sourceKey),
    );
    const localPublisher =
      env.HOSTED_SELECTION_TEAM_PUBLISHER.getByName(publisherName);
    const assignments = () => rows(chain, 'selectionAssignments');
    const subscriptions = () => rows(publisher, 'subscriptions');
    const blueSubscriptions = () => rows(bluePublisher, 'subscriptions');
    const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
    assert(zerospinSecretKey);
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const api = await gateway.getSystemApi({ zerospinSecretKey });
    const oldNamed = await gateway.getServiceApi({
      ...users,
      zerospinSecretKey,
    });
    const viewer = await authenticateViewer(users);
    const oldSession = await viewer.access.authorize(viewer.sessionRequest);
    const snapshot = {
      args: [{ nodeId: null }] as [{ nodeId: null }],
      traceContext: null,
    };

    const teamRelease = {
      aggregateName: team.aggregateName,
      aggregateVersion: team.aggregateVersion,
    };
    await expectHostedRetirementRefusal(
      baseline,
      incumbentPins,
      [teamRelease],
      1,
      'Service users@1 requires Aggregate team@2 (subscription)',
    );
    for (const source of [team, blue]) {
      const command = Effect.runSync(
        prepareSystemAggregateCommand(system.aggregates.team.releases[2], {
          aggregateId: source.aggregateId,
          contractName: 'addMembers',
          payload: { suffix: 'original' },
        }),
      );
      expect(
        (
          await api.executeSystemAggregateCommand({
            args: [{ command }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    }
    await expect.poll(assignments).toHaveLength(4);
    await expect
      .poll(() => oldNamed.memberships!('all'))
      .toMatchObject({
        _tag: 'Success',
        success: [
          {
            aggregateId: team.aggregateId,
            resource: { id: 'mem_aliceoriginal' },
          },
          {
            aggregateId: team.aggregateId,
            resource: { id: 'mem_boboriginal' },
          },
          {
            aggregateId: blue.aggregateId,
            resource: { id: 'mem_aliceoriginal' },
          },
          {
            aggregateId: blue.aggregateId,
            resource: { id: 'mem_boboriginal' },
          },
        ],
      });
    const originalMemberships = await oldNamed.memberships!('all');
    assert(originalMemberships._tag === 'Success');
    expect(JSON.stringify(originalMemberships.success)).not.toContain(
      'internalNote',
    );
    const publisherDb = makeQueryDbVersion(system.aggregates.team.releases[2]);
    const publisherRead = prepareReadQuery(
      publisherDb.findMany(publisherDb.models.membership),
    );
    const ownerRows = (
      await api.executeAggregateQuery({
        args: [{ ...team, ...publisherRead.request }],
        traceContext: null,
      })
    ).result;
    assert(ownerRows._tag === 'Success');
    expect(publisherRead.mapRows(ownerRows.success.rows)).toContainEqual(
      expect.objectContaining({
        id: 'mem_aliceoriginal',
        internalNote: 'private:alice',
      }),
    );
    const sessionSnapshot = (await oldSession.getSnapshot(snapshot)).result;
    expect(sessionSnapshot).toMatchObject({
      _tag: 'Success',
      success: {
        resources: expect.arrayContaining([
          expect.objectContaining({ modelName: 'membership', userId: 'alice' }),
        ]),
      },
    });
    expect(JSON.stringify(sessionSnapshot)).not.toContain('internalNote');
    const fullLock = makeServiceSessionLock({
      ...viewer.definition,
      models: { ...viewer.definition.models, membership: ownedMembershipV1 },
      aggregateModels: { membership: ownedMembershipV1 },
    });
    const wrongSchema = await Effect.runPromise(
      validateServiceSessionLock({
        ...users,
        sessionName: viewer.definition.sessionName,
        serviceSessionLock: fullLock,
      }).pipe(Effect.provideService(System, system), Effect.flip),
    );
    expect(wrongSchema).toMatchObject({
      code: 'service-session-lock-unsupported',
      extra: { definitionPath: 'lock.models.membership.projectedShape' },
    });
    const originalCommand = Effect.runSync(
      prepareSystemServiceCommand(system.services.users.releases[1], {
        contractName: 'saveProfiles',
        payload: { organizationId: 'acme', suffix: 'before-fence' },
      }),
    );
    expect(
      (
        await api.executeServiceCommand({
          args: [{ command: originalCommand }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    const admissionPosition = () =>
      runInDurableObject(
        chain,
        ({ db, schema }) =>
          db.select().from(schema.admissionPosition).get()?.lastIndex,
      );
    const original = await assignments();
    for (const assignment of original.filter(row => row.inputTag === 'Delta')) {
      const { result } = await chain.getServiceCommand({
        serviceIndex: Number(assignment.destinationIndex),
      });
      assert(
        result._tag === 'Success' && result.success?.origin === 'subscription',
      );
      const { success: admitted } = result;
      expect(admitted).toMatchObject({
        origin: 'subscription',
        commandName: 'applySubscriptionDelta',
        contractVersion: 1,
        publisherName: 'team',
        publisherVersion: 2,
        sourceIndex: 1,
        payload: {
          subscription: 'directoryPublisher',
          sourceAggregateId: assignment.aggregateId,
          previousSourceIndex: 0,
          upserted: expect.arrayContaining([
            expect.objectContaining({
              id: 'mem_aliceoriginal',
              userId: 'alice',
            }),
          ]),
        },
      });
      expect(JSON.stringify(admitted.payload)).not.toContain('internalNote');
    }
    expect(original.filter(row => row.inputTag === 'Delta')).toHaveLength(2);
    for (const readSubscriptions of [subscriptions, blueSubscriptions]) {
      await expect.poll(readSubscriptions).toMatchObject([
        {
          enrolledAt: 0,
          acknowledgedIndex: 1,
          startCommandId: expect.stringMatching(/^cmd_users_/),
        },
      ]);
    }
    const [originalRed] = await subscriptions();
    assert(originalRed);

    // 2 — Delay the original End or lose its committed reply and verify the retirement fence.
    const resumeEnd = Promise.withResolvers<void>();
    const keepReceiving = await runInDurableObject(
      chain,
      (_, state) => (work: Promise<void>) => state.waitUntil(work),
    );
    let endReply: unknown;
    const admit = ServiceChain.prototype.admitAggregateSelection;
    let redEndAttempts = 0;
    let permitRetry = false;
    vi.spyOn(
      ServiceChain.prototype,
      'admitAggregateSelection',
    ).mockImplementation(async function (this: ServiceChain, request) {
      if (
        request.source.aggregateId !== team.aggregateId ||
        request.inputs[0]?._tag !== 'End'
      ) {
        return admit.call(this, request);
      }
      expect(request.inputs).toEqual([
        {
          _tag: 'End',
          sourceIndex: 1,
          startCommandId: originalRed.startCommandId,
        },
      ]);
      if (++redEndAttempts > 1) {
        if (!permitRetry) {
          throw new Error('Keep the publisher End unacknowledged');
        }
        return admit.call(this, request);
      }
      if (fault === 'delayed-request') {
        // Release the sender for eviction while the receiver retains the
        // original request. The continuation has not reached admission yet.
        keepReceiving(
          resumeEnd.promise.then(async () => {
            endReply = (await admit.call(this, request)).result;
          }),
        );
        throw new Error('End transport interrupted before admission');
      }
      endReply = (await admit.call(this, request)).result;
      throw new Error('Lost committed End reply');
    });
    try {
      await activateHostedRetirement(baseline, incumbentPins, [users], 1);
      expect((await catalog().retireReleases([users])).result).toMatchObject({
        _tag: 'Success',
        success: { status: 'retiring', releases: [users] },
      });
      await expect
        .poll(() => (fault === 'lost-reply' ? endReply : redEndAttempts))
        .toBeTruthy();
      expect(await subscriptions()).toMatchObject([
        {
          ...originalRed,
          stopSourceIndex: 1,
          stopSelectedThrough: 1,
          endCommandId: null,
        },
      ]);
      const before = (await assignments()).filter(
        row => row.aggregateId === team.aggregateId,
      );
      const originalTeam = original.filter(
        row => row.aggregateId === team.aggregateId,
      );
      expect(before).toHaveLength(
        originalTeam.length + (fault === 'lost-reply' ? 1 : 0),
      );
      expect(before.slice(0, originalTeam.length)).toEqual(originalTeam);
      expect((await oldSession.getSnapshot(snapshot)).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
      await expect(oldNamed.memberships!('all')).rejects.toMatchObject({
        code: 'owner-release-retired',
      });
      await expect
        .poll(async () => (await blueSubscriptions())[0])
        .toMatchObject({
          endCommandId: expect.stringMatching(/^cmd_/),
        });
      const [stoppedBlue] = await blueSubscriptions();
      assert(stoppedBlue);
      const admittedBeforeRefusal = await admissionPosition();
      const heldCommand = Effect.runSync(
        prepareSystemServiceCommand(system.services.users.releases[1], {
          contractName: 'saveProfiles',
          payload: { organizationId: 'acme', suffix: 'must-not-admit' },
        }),
      );
      expect(
        (
          await api.executeServiceCommand({
            args: [{ command: heldCommand }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
      expect(await admissionPosition()).toBe(admittedBeforeRefusal);
      await expectHostedRetirementRefusal(
        baseline,
        incumbentPins,
        [users, teamRelease],
        2,
        'overlap an existing retirement group',
      );
      // 3 — Attempt successor activation while the stop is pending.
      const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
      expect(
        await deploy({
          action: 'begin',
          ...attempt,
          spec: makeRetirementSpec(candidate, [users]),
          modules: pins.map(({ release, buildSha256 }) => ({
            release,
            buildSha256,
          })),
          expectedServingOrder: 2,
          expectedCatalogOrder: 2,
        }),
      ).toMatchObject({ status: 'ready' });
      const commit = { action: 'commit', ...attempt, pins };
      const blocked = await deploy(commit).then(
        value => ({ value }),
        (error: unknown) => ({ error }),
      );
      expect(blocked).toMatchObject({
        error: { code: 'selection-enrollment-stop-pending' },
      });
      const candidateViewer = await authenticateViewer(successor);
      const candidateSession = await candidateViewer.access.authorize(
        candidateViewer.sessionRequest,
      );
      expect(
        (await candidateSession.getSnapshot(snapshot)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'session-access-unavailable' },
      });
      expect(await subscriptions()).toMatchObject([
        {
          ...originalRed,
          stopSourceIndex: 1,
          stopSelectedThrough: 1,
          endCommandId: null,
        },
      ]);

      if (fault === 'lost-reply') {
        // Source commits later than the stop belong in the successor snapshot.
        const command = Effect.runSync(
          prepareSystemAggregateCommand(system.aggregates.team.releases[2], {
            aggregateId: team.aggregateId,
            contractName: 'addMembers',
            payload: { suffix: 'after-stop' },
          }),
        );
        expect(
          (
            await api.executeSystemAggregateCommand({
              args: [{ command }],
              traceContext: null,
            })
          ).result,
        ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
        expect(
          (await assignments()).filter(
            row => row.aggregateId === team.aggregateId,
          ),
        ).toEqual(before);
        expect(await subscriptions()).toMatchObject([
          {
            stopSourceIndex: 1,
            stopSelectedThrough: 1,
            endCommandId: null,
          },
        ]);
      }

      // 4 — Recover the End after publisher eviction, restart SystemRepo and retry activation.
      permitRetry = true;
      await evictDurableObject(localPublisher);
      await expect
        .poll(async () => (await subscriptions())[0], { timeout: 10_000 })
        .toMatchObject({
          stopSourceIndex: 1,
          endCommandId: expect.stringMatching(/^cmd_/),
        });
      const [stoppedRed] = await subscriptions();
      assert(stoppedRed);
      const redEnd = (await assignments()).find(
        row => row.id === stoppedRed.endCommandId,
      );
      expect(redEnd).toMatchObject({
        aggregateId: team.aggregateId,
        inputTag: 'End',
        sourceIndex: 1,
        predecessorCommandId: originalRed.startCommandId,
      });
      assert(redEnd);
      await evictDurableObject(catalog());
      expect(await runDurableObjectAlarm(catalog())).toBe(true);
      await expectHostedRetirementComplete([users]);
      expect(await deploy(commit)).toMatchObject({
        outcome: 'activated',
        servingOrder: 3,
      });
      const activeRed = (await subscriptions()).at(-1);
      const activeBlue = (await blueSubscriptions()).at(-1);
      assert(activeRed && activeBlue);
      const recovered = await assignments();
      expect(recovered).toHaveLength(8);
      expect(new Set(recovered.map(row => row.id)).size).toBe(8);
      expect(recovered).toContainEqual(redEnd);

      // 5 — Check the original reply, scoped history and subsequent Team updates after reopening.
      resumeEnd.resolve();
      await expect
        .poll(() => endReply)
        .toMatchObject({
          _tag: 'Success',
          success: [
            {
              id: redEnd.id,
              sourceIndex: 1,
              destinationIndex: redEnd.destinationIndex,
            },
          ],
        });
      expect(await assignments()).toEqual(recovered);
      expect((await subscriptions()).at(-1)).toEqual(activeRed);

      const current = await gateway.getServiceApi({
        ...successor,
        zerospinSecretKey,
      });
      const currentMemberships = await current.memberships!('all');
      if (fault === 'delayed-request') {
        expect(currentMemberships).toEqual(originalMemberships);
      } else {
        assert(
          originalMemberships._tag === 'Success' &&
            Array.isArray(originalMemberships.success),
        );
        expect(currentMemberships).toMatchObject({
          _tag: 'Success',
          success: expect.arrayContaining([
            ...originalMemberships.success,
            expect.objectContaining({
              aggregateId: team.aggregateId,
              resource: expect.objectContaining({ id: 'mem_aliceafter-stop' }),
            }),
            expect.objectContaining({
              aggregateId: team.aggregateId,
              resource: expect.objectContaining({ id: 'mem_bobafter-stop' }),
            }),
          ]),
        });
      }
      expect((await oldSession.getSnapshot(snapshot)).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
      const consumer = await Effect.runPromise(
        getServiceVersionRepo({ key: { systemId, ...successor } }),
      );
      for (const [source, closed, opened] of [
        [team, stoppedRed, activeRed],
        [blue, stoppedBlue, activeBlue],
      ] as const) {
        const freshPosition =
          source.aggregateId === team.aggregateId && fault === 'lost-reply'
            ? 2
            : 1;
        expect(opened).toMatchObject({
          serviceVersion: 2,
          enrolledAt: freshPosition,
          previousEndCommandId: closed.endCommandId,
          endCommandId: null,
        });
        const end = recovered.find(row => row.id === closed.endCommandId);
        const start = recovered.find(row => row.id === opened.startCommandId);
        assert(end && start);
        expect(end).toMatchObject({
          aggregateId: source.aggregateId,
          inputTag: 'End',
          sourceIndex: 1,
          predecessorCommandId: closed.startCommandId,
        });
        expect(start).toMatchObject({
          aggregateId: source.aggregateId,
          inputTag: 'Initial',
          sourceIndex: freshPosition,
          predecessorCommandId: end.id,
        });
        expect(start.destinationIndex).toBeGreaterThan(
          Number(end.destinationIndex),
        );
        const { result } = await chain.getServiceCommand({
          serviceIndex: Number(start.destinationIndex),
        });
        assert(
          result._tag === 'Success' &&
            result.success?.origin === 'subscription',
        );
        expect(result.success).toMatchObject({
          id: start.id,
          commandName: 'startSubscription',
          payload: {
            sourceAggregateId: source.aggregateId,
            rows: expect.arrayContaining([
              expect.objectContaining({
                id: 'mem_aliceoriginal',
                userId: 'alice',
              }),
            ]),
          },
        });
        expect(JSON.stringify(result.success.payload)).not.toContain(
          'internalNote',
        );
        expect(JSON.stringify(currentMemberships)).not.toContain(
          'internalNote',
        );
        const prefix = `mem_${source.aggregateId.length}:${source.aggregateId}:mem_`;
        expect(
          (
            await consumer.readEvaluatedCommand({
              serviceIndex: Number(end.destinationIndex),
            })
          ).result,
        ).toMatchObject({
          _tag: 'Success',
          success: {
            id: end.id,
            commandName: 'endSubscription',
            payload: { sourceAggregateId: source.aggregateId },
            operations: [
              { operationName: 'delete', resourceId: prefix + 'aliceoriginal' },
              { operationName: 'delete', resourceId: prefix + 'boboriginal' },
            ],
          },
        });
        expect(
          (
            await consumer.readEvaluatedCommand({
              serviceIndex: Number(start.destinationIndex),
            })
          ).result,
        ).toMatchObject({
          _tag: 'Success',
          success: {
            id: start.id,
            commandName: 'startSubscription',
            payload: { sourceAggregateId: source.aggregateId },
            operations: Array.from({ length: 2 * freshPosition }, () => ({
              operationName: 'create',
            })),
          },
        });
      }
      for (const source of [team, blue]) {
        const command = Effect.runSync(
          prepareSystemAggregateCommand(system.aggregates.team.releases[2], {
            aggregateId: source.aggregateId,
            contractName: 'addMembers',
            payload: { suffix: 'reopened' },
          }),
        );
        expect(
          (
            await api.executeSystemAggregateCommand({
              args: [{ command }],
              traceContext: null,
            })
          ).result,
        ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      }
      await expect.poll(assignments).toHaveLength(10);
      await expect
        .poll(() => current.memberships!('all'))
        .toMatchObject({
          _tag: 'Success',
          success: [
            ...(fault === 'lost-reply'
              ? [
                  {
                    aggregateId: team.aggregateId,
                    resource: { id: 'mem_aliceafter-stop' },
                  },
                ]
              : []),
            {
              aggregateId: team.aggregateId,
              resource: { id: 'mem_aliceoriginal' },
            },
            {
              aggregateId: team.aggregateId,
              resource: { id: 'mem_alicereopened' },
            },
            ...(fault === 'lost-reply'
              ? [
                  {
                    aggregateId: team.aggregateId,
                    resource: { id: 'mem_bobafter-stop' },
                  },
                ]
              : []),
            {
              aggregateId: team.aggregateId,
              resource: { id: 'mem_boboriginal' },
            },
            {
              aggregateId: team.aggregateId,
              resource: { id: 'mem_bobreopened' },
            },
            {
              aggregateId: blue.aggregateId,
              resource: { id: 'mem_aliceoriginal' },
            },
            {
              aggregateId: blue.aggregateId,
              resource: { id: 'mem_alicereopened' },
            },
            {
              aggregateId: blue.aggregateId,
              resource: { id: 'mem_boboriginal' },
            },
            {
              aggregateId: blue.aggregateId,
              resource: { id: 'mem_bobreopened' },
            },
          ],
        });
    } finally {
      resumeEnd.resolve();
    }
  },
  25_000,
);

// 1. Activate both Users releases on the same Team stream.
// 2. Retire the original evaluator and refuse its retained Session.
// 3. Publish a delta and verify Users@2 reads it through the original binding.
retirementTest(
  'keeps delivering an exact Team selection after its first Users evaluator retires',
  async () => {
    // 1 — Activate both Users releases on the same Team stream.
    await manualCatalogAlarm();
    await acceptInitialHostedCatalog(
      baseline,
      incumbentPins,
      team.aggregateName,
      [team.aggregateId],
    );
    await acceptHostedSuccessor(candidate, pins);
    const systemId = getInstanceSystemId();
    const chain = Effect.runSync(
      getServiceChain({ key: { systemId, ...successor } }),
    );
    const publisher = await Effect.runPromise(
      getAggregateVersionRepo({ key: { systemId, ...team } }),
    );
    const assignments = () => rows(chain, 'selectionAssignments');
    const subscriptions = () => rows(publisher, 'subscriptions');
    const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
    assert(zerospinSecretKey);
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const api = await gateway.getSystemApi({ zerospinSecretKey });
    const old = await authenticateViewer(users);
    const oldSession = await old.access.authorize(old.sessionRequest);
    const snapshot = {
      args: [{ nodeId: null }] as [{ nodeId: null }],
      traceContext: null,
    };
    expect((await oldSession.getSnapshot(snapshot)).result._tag).toBe(
      'Success',
    );
    const current = await gateway.getServiceApi({
      ...successor,
      zerospinSecretKey,
    });
    expect(await current.memberships!('all')).toEqual({
      _tag: 'Success',
      success: [],
    });
    const before = await assignments();
    const [stream] = await subscriptions();
    assert(stream);
    expect(before).toHaveLength(1);
    expect(stream).toMatchObject({
      serviceVersion: 1,
      startCommandId: before[0]!.id,
      stopSourceIndex: null,
    });

    // 2 — Retire the original evaluator and refuse its retained Session.
    await activateHostedRetirement(candidate, pins, [users], 2);
    await expectHostedRetirementComplete([users]);
    expect((await oldSession.getSnapshot(snapshot)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'owner-release-retired' },
    });

    // 3 — Publish a delta and verify Users@2 reads it through the original binding.
    const command = Effect.runSync(
      prepareSystemAggregateCommand(system.aggregates.team.releases[2], {
        aggregateId: team.aggregateId,
        contractName: 'addMembers',
        payload: { suffix: 'sibling' },
      }),
    );
    expect(
      (
        await api.executeSystemAggregateCommand({
          args: [{ command }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    await expect.poll(assignments).toMatchObject([
      before[0],
      {
        sourceIndex: 1,
        destinationIndex: 2,
        id: expect.stringMatching(/^cmd_/),
      },
    ]);
    const [, delivered] = await assignments();
    await expect.poll(subscriptions).toMatchObject([
      {
        ...stream,
        acknowledgedIndex: 1,
        acknowledgedCommandId: delivered!.id,
        destinationIndex: 2,
      },
    ]);
    await expect
      .poll(() => current.memberships!('all'))
      .toMatchObject({
        _tag: 'Success',
        success: [
          {
            aggregateId: team.aggregateId,
            resource: { id: 'mem_alicesibling' },
          },
          { aggregateId: team.aggregateId, resource: { id: 'mem_bobsibling' } },
        ],
      });
  },
  15_000,
);

// 1. Install receiver barriers for the original Start and End calls.
// 2. Hold the original Start through sender expiry, then lose a committed retry reply.
// 3. Hold the original End through sender expiry and observe its acknowledged retry.
// 4. Run catalog recovery and reopen the selection at the same source position.
// 5. Release both originals and verify exact assignments and continued delivery after eviction.
retirementTest(
  'recovers expired Team deliveries and a lost Start reply at source zero',
  async () => {
    // 1 — Install receiver barriers for the original Start and End calls.
    await manualCatalogAlarm();
    const systemId = getInstanceSystemId();
    const source = { systemId, ...team };
    const chain = Effect.runSync(
      getServiceChain({ key: { systemId, ...users } }),
    );
    const publisher = await Effect.runPromise(
      getAggregateVersionRepo({ key: source }),
    );
    const publisherName = Effect.runSync(
      aggregateVersionRepoNameUtils.makeName(source),
    );
    const publisherStub =
      env.HOSTED_SELECTION_TEAM_PUBLISHER.getByName(publisherName);
    const subscriptions = () => rows(publisher, 'subscriptions');
    const assignments = () => rows(chain, 'selectionAssignments');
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

    const keepReceiving = await runInDurableObject(
      chain,
      (_, state) => (work: Promise<unknown>) => state.waitUntil(work),
    );
    const resumeStart = Promise.withResolvers<void>();
    const resumeEnd = Promise.withResolvers<void>();
    let startAttempts = 0;
    let endAttempts = 0;
    const admit = ServiceChain.prototype.admitAggregateSelection;
    let lateStart: unknown;
    let lateEnd: unknown;
    let lostStart: unknown;
    const retryLostStart = Promise.withResolvers<void>();
    vi.spyOn(
      ServiceChain.prototype,
      'admitAggregateSelection',
    ).mockImplementation(async function (this: ServiceChain, request) {
      const input = request.inputs[0];
      if (input?._tag === 'Initial' && input.previousEndCommandId === null) {
        startAttempts++;
        if (startAttempts === 1) {
          const admission = resumeStart.promise.then(async () => {
            const reply = await admit.call(this, request);
            lateStart = reply.result;
            return reply;
          });
          keepReceiving(admission);
          return admission;
        }
        if (startAttempts === 2) {
          lostStart = (await admit.call(this, request)).result;
          await retryLostStart.promise;
          throw new Error('Lost committed Start reply');
        }
      }
      if (input?._tag === 'End') {
        endAttempts++;
        if (endAttempts === 1) {
          const admission = resumeEnd.promise.then(async () => {
            const reply = await admit.call(this, request);
            lateEnd = reply.result;
            return reply;
          });
          keepReceiving(admission);
          return admission;
        }
      }
      return admit.call(this, request);
    });
    try {
      // 2 — Hold the original Start through sender expiry, then lose a committed retry reply.
      const commit = { action: 'commit', ...initial, pins: incumbentPins };
      await env.SELECTION_CLOCK.holdDeadline();
      const interrupted = deploy(commit).then(
        value => ({ value }),
        (error: unknown) => ({ error }),
      );
      await expect.poll(() => startAttempts).toBe(1);
      expect(await assignments()).toEqual([]);
      expect(await subscriptions()).toMatchObject([
        { enrolledAt: 0, startCommandId: null },
      ]);
      await expect
        .poll(() => env.SELECTION_CLOCK.alarmFired(publisherName), {
          timeout: 10_000,
        })
        .toBe(true);
      expect(startAttempts).toBe(1);
      await env.SELECTION_CLOCK.expireDeadline();
      await expect
        .poll(() => lostStart, { timeout: 10_000 })
        .toMatchObject({ _tag: 'Success' });
      expect(await interrupted).toMatchObject({
        error: { code: 'selection-admission-timeout' },
      });
      const [start] = await assignments();
      assert(start);
      expect(start).toMatchObject({
        inputTag: 'Initial',
        sourceIndex: 0,
        destinationIndex: 1,
      });
      expect(await subscriptions()).toMatchObject([
        { startCommandId: null, acknowledgedCommandId: null },
      ]);
      retryLostStart.resolve();
      await expect
        .poll(subscriptions, { timeout: 8_000 })
        .toMatchObject([
          { startCommandId: start.id, acknowledgedCommandId: start.id },
        ]);
      expect(await assignments()).toEqual([start]);
      expect(await deploy(commit)).toMatchObject({
        outcome: 'activated',
        servingOrder: 1,
      });

      // 3 — Hold the original End through sender expiry and observe its acknowledged retry.
      await env.SELECTION_CLOCK.holdDeadline();
      await activateHostedRetirement(baseline, incumbentPins, [users], 1);
      expect((await catalog().retireReleases([users])).result).toMatchObject({
        _tag: 'Success',
        success: { status: 'retiring', releases: [users] },
      });
      await expect.poll(() => endAttempts).toBe(1);
      expect(await subscriptions()).toMatchObject([
        { stopSourceIndex: 0, endCommandId: null },
      ]);
      expect(await assignments()).toEqual([start]);
      // Expire only the sender. No caller requests a retry.
      await expect
        .poll(() => env.SELECTION_CLOCK.alarmFired(publisherName), {
          timeout: 10_000,
        })
        .toBe(true);
      expect(endAttempts).toBe(1);
      await env.SELECTION_CLOCK.expireDeadline();
      await expect.poll(subscriptions, { timeout: 10_000 }).toMatchObject([
        {
          stopSourceIndex: 0,
          endCommandId: expect.stringMatching(/^cmd_users_/),
        },
      ]);
      const [, end] = await assignments();
      assert(end);
      expect(end).toMatchObject({
        inputTag: 'End',
        sourceIndex: 0,
        destinationIndex: 2,
        predecessorCommandId: start.id,
      });

      // 4 — Run catalog recovery and reopen the selection at the same source position.
      await evictDurableObject(catalog());
      expect(await runDurableObjectAlarm(catalog())).toBe(true);
      await expectHostedRetirementComplete([users]);
      await acceptHostedSuccessor(
        makeRetirementSpec(candidate, [users]),
        pins,
        2,
      );
      const [, , fresh] = await assignments();
      assert(fresh);
      expect(fresh).toMatchObject({
        inputTag: 'Initial',
        sourceIndex: 0,
        destinationIndex: 3,
        predecessorCommandId: end.id,
      });
      expect(new Set([start.id, end.id, fresh.id]).size).toBe(3);
      const active = (await subscriptions()).at(-1);
      expect(active).toMatchObject({
        serviceVersion: 2,
        previousEndCommandId: end.id,
        startCommandId: fresh.id,
        endCommandId: null,
      });

      // 5 — Release both originals and verify exact assignments and continued delivery after eviction.
      expect(lateStart).toBeUndefined();
      expect(lateEnd).toBeUndefined();
      resumeStart.resolve();
      resumeEnd.resolve();
      await expect
        .poll(() => [lateStart, lateEnd, lostStart])
        .toMatchObject(
          [start, end, start].map(assignment => ({
            _tag: 'Success',
            success: [
              {
                id: assignment.id,
                sourceIndex: 0,
                destinationIndex: assignment.destinationIndex,
              },
            ],
          })),
        );
      expect(await assignments()).toEqual([start, end, fresh]);
      expect((await subscriptions()).at(-1)).toEqual(active);
      await evictDurableObject(publisherStub);
      expect((await subscriptions()).at(-1)).toEqual(active);

      const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
      assert(zerospinSecretKey);
      const gateway = new GatewayApi(
        Layer.succeed(GatewayRequest, { signal: undefined }),
      );
      const api = await gateway.getSystemApi({ zerospinSecretKey });
      const current = await gateway.getServiceApi({
        ...successor,
        zerospinSecretKey,
      });
      expect(await current.memberships!('all')).toEqual({
        _tag: 'Success',
        success: [],
      });
      const command = Effect.runSync(
        prepareSystemAggregateCommand(system.aggregates.team.releases[2], {
          aggregateId: team.aggregateId,
          contractName: 'addMembers',
          payload: { suffix: 'after-expiry' },
        }),
      );
      expect(
        (
          await api.executeSystemAggregateCommand({
            args: [{ command }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      await expect
        .poll(() => current.memberships!('all'))
        .toMatchObject({
          _tag: 'Success',
          success: ['alice', 'bob'].map(userId => ({
            aggregateId: team.aggregateId,
            resource: { id: `mem_${userId}after-expiry` },
          })),
        });
      expect(await assignments()).toMatchObject([
        start,
        end,
        fresh,
        { inputTag: 'Delta', sourceIndex: 1, destinationIndex: 4 },
      ]);
    } finally {
      resumeStart.resolve();
      resumeEnd.resolve();
      retryLostStart.resolve();
      await env.SELECTION_CLOCK.resetDeadline();
    }
  },
  45_000,
);
