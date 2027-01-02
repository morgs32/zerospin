import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import {
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { prepareSystemAggregateCommand } from '@zerospin/core/utils/getSystemApi/prepareSystemAggregateCommand';
import { prepareSystemServiceCommand } from '@zerospin/core/utils/getSystemApi/prepareSystemServiceCommand';
import type { ServiceVersionRepo } from '@zerospin/owner-release-worker/ServiceVersionRepo/ServiceVersionRepo';
/* oxlint-disable eslint/no-restricted-imports -- Inspect the hosted catalog and exact release's durable evidence. */
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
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

import { AggregateApi } from '../../../../packages/system-worker/src/AggregateApi/AggregateApi.ts';
import { aggregateVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { GatewayRequest } from '../../../../packages/system-worker/src/GatewayApi/GatewayRequest.ts';
import { getAggregateVersionChain } from '../../../../packages/system-worker/src/ownerOperations/releaseRepoNamespaces.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { serviceVersionRepoNameUtils } from '../../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoName.ts';
import { isReleaseRetired } from '../../../../packages/system-worker/src/SystemRepo/retireRelease/retiredRelease.ts';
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
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { exposed as profile } from '../selection/exposedProfileV1.ts';

import { makeHostedSelectionPins } from './hostedSelectionPins.ts';
import {
  acceptHostedSuccessor,
  acceptInitialHostedCatalog,
  activateHostedRetirement,
  expectHostedRetirementComplete,
  expectHostedRetirementRefusal,
} from './hostedSelectionSetup.ts';
import type { HostedSelectionAggregateRepo } from './hostedSelectionTestRepo.ts';
import { observeSessionSocket } from './observeSessionSocket.ts';
import { pinnedOlderConfig, system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      HOSTED_SELECTION_CONSUMER: DurableObjectNamespace<HostedSelectionAggregateRepo>;
      HOSTED_SELECTION_USERS_PUBLISHER: DurableObjectNamespace<ServiceVersionRepo>;
    }
  }
}

const it = testIn('selection-hosted-aggregate');
const retirementTest = testIn('selection-hosted-aggregate-retirement');

const organization = {
  aggregateName: 'organization',
  aggregateVersion: 1,
} as const;
const successor = { ...organization, aggregateVersion: 2 } as const;
const users = { serviceName: 'users', serviceVersion: 1 } as const;
const baseline = makeSystemSpec({ system: pinnedOlderConfig().system });
const candidate = makeSystemSpec({ system });
const pins = makeHostedSelectionPins(candidate);
const incumbentPins = pins.filter(
  ({ release }) =>
    !(
      'aggregateName' in release &&
      release.aggregateName === successor.aggregateName &&
      release.aggregateVersion === successor.aggregateVersion
    ),
);
const catalog = () => exports.SystemRepo.getByName('system');
const deploy = (input: unknown) =>
  catalog().hostedDeployment('selection-hosted-workerd', input);

function forwardOwnerMethod(binding: object, method: PropertyKey): unknown {
  const member: unknown = Reflect.get(binding, method);
  return typeof member === 'function'
    ? (...args: unknown[]) => Reflect.apply(member, binding, args)
    : member;
}

async function observeReplayEnrollment(
  chain: DurableObjectStub<AggregateChain>,
  observe: (version: number) => void,
) {
  await runInDurableObject(chain, (_, { storage: { sql } }) => {
    const exec = sql.exec.bind(sql);
    const enrolled = (version: number) =>
      exec(
        'select 1 from "replaySubscribers" where "aggregateVersion" = ?',
        version,
      ).toArray().length !== 0;
    vi.spyOn(sql, 'exec').mockImplementation((statement, ...bindings) => {
      const version = bindings[0];
      if (
        typeof version !== 'number' ||
        !statement.startsWith('insert into "replaySubscribers"')
      ) {
        return exec(statement, ...bindings);
      }
      const existed = enrolled(version);
      const result = exec(statement, ...bindings);
      if (!existed && enrolled(version)) observe(version);
      return result;
    });
  });
}

function manualCatalogAlarm() {
  return runInDurableObject(catalog(), (_, { storage }) => {
    const set = storage.setAlarm.bind(storage);
    // Keep the platform from racing the test's explicit dispatch of the real alarm.
    vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
      set(Date.now() + 60_000),
    );
  });
}

async function authenticateViewer(
  release: typeof organization | typeof successor,
  aggregateId: string,
) {
  const actor =
    system.aggregates.organization.releases[release.aggregateVersion].actors
      .readinessViewer;
  const actorAddress = {
    ...release,
    actorName: actor.name,
    actorVersion: actor.version,
  };
  const sessionName = 'readinessViewer';
  const lock = makeAggregateSessionLock({
    ...actorAddress,
    sessionName,
    identity: actor.authentication.identity,
    claimsSchema: actor.claimsSchema,
    models: actor.exposedModels,
    serviceModels: { profile },
    modelNames: Object.keys(actor.exposedModels),
    contracts: actor.contracts,
  });
  const access = await new AggregateApi({
    systemName: system.name,
    ...actorAddress,
  }).authenticate({
    credentials: { token: 'fixture-readiness-token' },
    aggregateId,
  });
  return {
    access,
    sessionRequest: { sessionName, aggregateSessionLock: lock },
  };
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
  // 1 — Activate the incumbent while retaining the original Gateway capabilities.
  await manualCatalogAlarm();
  const systemId = getInstanceSystemId();
  const initial = await acceptInitialHostedCatalog(
    baseline,
    incumbentPins,
    organization.aggregateName,
    ['acme', 'atlas'],
  );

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
  const gateway = new GatewayApi(
    Layer.succeed(GatewayRequest, { signal: undefined }),
  );
  const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
  assert(zerospinSecretKey);
  const api = await gateway.getSystemApi({ zerospinSecretKey });
  const runtime = system.aggregates.organization.releases[2];
  const incumbentNamed = await gateway.getAggregateApi({
    ...organization,
    aggregateId: key.aggregateId,
    zerospinSecretKey,
  });
  const candidateAddress = {
    ...successor,
    aggregateId: key.aggregateId,
    zerospinSecretKey,
  };
  const appPins = () =>
    runInDurableObject(catalog(), (_, { storage: { kv } }) =>
      registeredReleaseUses(kv, successor).filter(
        use =>
          use.repoType === 'AggregateVersionRepo' &&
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
  const incumbentSession = await authenticateViewer(
    organization,
    key.aggregateId,
  ).then(viewer => viewer.access.openSession(viewer.sessionRequest));
  const incumbentSnapshot = (await incumbentSession.getSnapshot(snapshot))
    .result;
  assert(
    incumbentSnapshot._tag === 'Success',
    incumbentSnapshot._tag === 'Failure'
      ? incumbentSnapshot.failure.code +
          ': ' +
          incumbentSnapshot.failure.message
      : undefined,
  );
  expect(incumbentSnapshot.success.aggregateIndex).toBe(1);
  function observeNamedRegistration() {
    const attempts: unknown[] = [];
    const register = SystemRepo.prototype.registerReleaseUse;
    const registrationSpy = vi
      .spyOn(SystemRepo.prototype, 'registerReleaseUse')
      .mockImplementation(
        async function (this: SystemRepo, registration, hosted) {
          const reply = await register.call(this, registration, hosted);
          if (
            registration.repoType === 'AggregateVersionRepo' &&
            registration.repoName === consumerName
          ) {
            attempts.push({ registration, result: reply.result });
          }
          return reply;
        },
      );
    return { attempts, registrationSpy };
  }
  expect(await incumbentNamed.profiles!('all')).toEqual({
    _tag: 'Success',
    success: [],
  });
  const incumbentRepo = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...key, ...organization } }),
  );
  async function queryProfiles(
    release: typeof organization | typeof successor,
  ) {
    const read = prepareReadQuery(
      makeQueryDbVersion(
        system.aggregates.organization.releases[release.aggregateVersion],
      ).findMany(profile, { orderBy: { id: 'asc' } }),
    );
    const { result } = await api.executeAggregateQuery({
      args: [{ ...release, aggregateId: key.aggregateId, ...read.request }],
      traceContext: null,
    });
    if (result._tag === 'Failure') return result;
    expect(result.success.compilerVersion).toBe(read.compilerVersion);
    expect(result.success.layout).toEqual(read.layout);
    return { _tag: 'Success', rows: read.mapRows(result.success.rows) };
  }
  const command = Effect.runSync(
    prepareSystemAggregateCommand(runtime, {
      aggregateId: key.aggregateId,
      contractName: 'addTeamMember',
      payload: { userId: 'member-after-grant' },
    }),
  );
  const requiredRows = [
    { id: 'pro_alicerequired', username: 'Alice' },
    { id: 'pro_bobrequired', username: 'Bob' },
  ];
  const allRows = [
    { id: 'pro_alicelater', username: 'Alice' },
    requiredRows[0],
    { id: 'pro_boblater', username: 'Bob' },
    requiredRows[1],
  ];
  expect(await queryProfiles(organization)).toEqual({
    _tag: 'Success',
    rows: [],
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
  const enrollmentRequests: string[] = [];
  const coldWakes: string[] = [];
  const effectiveEnrollments: { aggregateId: string; version: number }[] = [];
  const atlasCatchupAttempts: string[] = [];
  const atlasEvaluations: {
    version: number;
    index: number;
    appliedId?: string;
  }[] = [];
  const atlasOwnerBinding = getOwnerReleaseBindingName(successor);
  const atlasOwner = env[atlasOwnerBinding];
  assert(atlasOwner);
  const atlasPredecessorBinding = getOwnerReleaseBindingName(organization);
  const atlasPredecessorOwner = env[atlasPredecessorBinding];
  assert(atlasPredecessorOwner);
  function observeAtlasOwner(owner: NonNullable<typeof atlasOwner>) {
    return new Proxy(owner, {
      get(binding, method) {
        if (method === 'readAggregateEvaluatedCommand') {
          const read: typeof owner.readAggregateEvaluatedCommand = async (
            address,
            position,
          ) => {
            const evaluation: (typeof atlasEvaluations)[number] = {
              version: address.aggregateVersion,
              index: position.aggregateIndex,
            };
            if (address.aggregateId === 'atlas') {
              atlasEvaluations.push(evaluation);
            }
            const reply = await binding.readAggregateEvaluatedCommand(
              address,
              position,
            );
            if (
              reply.result._tag === 'Success' &&
              reply.result.success.outcome._tag === 'Success'
            ) {
              evaluation.appliedId = reply.result.success.id;
            }
            return reply;
          };
          return read;
        }
        return forwardOwnerMethod(binding, method);
      },
    });
  }
  const { onRepoStartup, enrollAggregateReleases } = AggregateChain.prototype;
  const startup = vi
    .spyOn(AggregateChain.prototype, 'onRepoStartup')
    .mockImplementation(function (this: AggregateChain) {
      if (this.key.aggregateName === 'organization') {
        coldWakes.push(this.key.aggregateId);
      }
      return onRepoStartup.call(this);
    });
  for (const aggregateId of ['acme', 'atlas']) {
    const instance = Effect.runSync(
      AggregateChain.getRepo({ key: { ...key, aggregateId } }),
    );
    await evictDurableObject(instance);
    await observeReplayEnrollment(instance, version =>
      effectiveEnrollments.push({ aggregateId, version }),
    );
  }
  const enrolled = vi
    .spyOn(AggregateChain.prototype, 'enrollAggregateReleases')
    .mockImplementation(function (this: AggregateChain) {
      if (this.key.aggregateName === 'organization') {
        enrollmentRequests.push(this.key.aggregateId);
      }
      return enrollAggregateReleases.call(this);
    });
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
          if (input.initializationId && input.binding.aggregateId === 'atlas') {
            atlasCatchupAttempts.push(input.initializationId);
          }
          const result = await binding.catchupServiceSelection(
            source,
            input,
            lifetime,
          );
          if (
            input.initializationId &&
            input.binding.aggregateId === key.aggregateId &&
            result.result._tag === 'Success'
          ) {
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
      return forwardOwnerMethod(binding, name);
    },
  });
  Reflect.set(env, subscriber, routing);
  Reflect.set(env, atlasOwnerBinding, observeAtlasOwner(atlasOwner));
  Reflect.set(
    env,
    atlasPredecessorBinding,
    observeAtlasOwner(atlasPredecessorOwner),
  );
  try {
    // 2 — Interrupt Acme after Atlas finishes and observe pending access and admission refusals.
    const interrupted = deploy(commit).then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    await expect.poll(() => waitingForRequiredUpdate).toBe(true);
    await expect
      .poll(async () => {
        const { pending } = await readinessState();
        if (!pending) return false;
        const prefix = ownerStartupCheckpointPrefix(pending);
        const entries = await checkpoints(prefix);
        return entries.some(
          ([key, value]) =>
            key === prefix + JSON.stringify(['organization', 'atlas']) &&
            Array.isArray(value),
        );
      })
      .toBe(true);
    const atlasKey = { ...key, aggregateId: 'atlas' };
    const atlasChain = Effect.runSync(
      AggregateChain.getRepo({ key: atlasKey }),
    );
    const [atlasAssignment] = await rows(atlasChain, 'selectionAssignments');
    expect(atlasAssignment).toMatchObject({
      sourceIndex: 0,
      destinationIndex: 1,
    });
    assert(atlasAssignment);
    const completedAtlasEvaluations = atlasEvaluations.map(entry => ({
      ...entry,
    }));
    expect(completedAtlasEvaluations).toEqual(
      expect.arrayContaining([
        { version: 1, index: 1, appliedId: atlasAssignment.id },
        { version: 2, index: 1, appliedId: atlasAssignment.id },
      ]),
    );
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
    expect(enrollmentRequests.toSorted()).toEqual(['acme', 'atlas']);
    expect(coldWakes.toSorted()).toEqual(['acme', 'atlas']);
    expect(effectiveEnrollments).toEqual(
      expect.arrayContaining([
        { aggregateId: 'acme', version: 2 },
        { aggregateId: 'atlas', version: 2 },
      ]),
    );
    expect(effectiveEnrollments).toHaveLength(2);
    expect(atlasCatchupAttempts).toEqual([
      ownerInitializationId(before.pending),
    ]);
    expect(atlasEvaluations).toEqual(completedAtlasEvaluations);
    expect(captured).toEqual([
      { id: ownerInitializationId(before.pending), through: 1 },
    ]);
    expect(before.releaseGrant).toBe('pending');
    expect(before.instanceGrant).toBeUndefined();
    expect(await assignments()).toMatchObject([
      { sourceIndex: 0, destinationIndex: 1 },
      { sourceIndex: 1, destinationIndex: 2 },
    ]);
    expect(await rows(publisher, 'subscriptions')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          aggregateId: key.aggregateId,
          enrolledAt: 0,
          acknowledgedIndex: 1,
        }),
        expect.objectContaining({
          aggregateId: 'atlas',
          enrolledAt: 0,
          acknowledgedIndex: 0,
        }),
      ]),
    );
    expect(await rows(publisher, 'subscriptions')).toHaveLength(2);
    expect(await rows(publisher, 'pendingChanges')).toEqual([]);
    const refused = {
      _tag: 'Failure',
      failure: { code: 'owner-release-not-ready' },
    };
    expect(await queryProfiles(successor)).toMatchObject(refused);
    const pendingSession = await authenticateViewer(
      successor,
      key.aggregateId,
    ).then(viewer => viewer.access.openSession(viewer.sessionRequest));
    expect((await pendingSession.getSnapshot(snapshot)).result).toMatchObject(
      unavailable,
    );
    await expect(gateway.getAggregateApi(candidateAddress)).rejects.toThrow(
      'owner-release-not-ready',
    );
    const { attempts, registrationSpy } = observeNamedRegistration();
    try {
      await expect(
        async () => await consumer.readReleaseApi('profiles', 'all'),
      ).rejects.toThrow('owner-release-not-ready');
    } finally {
      registrationSpy.mockRestore();
    }
    expect(attempts).toMatchObject([
      {
        registration: {
          release: successor,
          repoType: 'AggregateVersionRepo',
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
    expect(await incumbentNamed.profiles!('all')).toMatchObject({
      _tag: 'Success',
      success: requiredRows,
    });
    const beforeRefusal = await progress();
    expect(beforeRefusal).toMatchObject({
      admittedThroughIndex: 2,
      finalizedThroughIndex: 2,
    });
    expect(
      (
        await api.executeSystemAggregateCommand({
          args: [{ command }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject(refused);
    expect(await progress()).toEqual(beforeRefusal);
    expect((await incumbentRepo.catchupCommands(2)).result._tag).toBe(
      'Success',
    );
    expect(await queryProfiles(organization)).toMatchObject({
      _tag: 'Success',
      rows: requiredRows,
    });
    expect((await evaluated(2)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });

    const laterCommand = Effect.runSync(
      prepareSystemServiceCommand(system.services.users.releases[1], {
        contractName: 'saveProfiles',
        payload: { organizationId: 'acme', suffix: 'later' },
      }),
    );
    expect(
      (
        await api.executeServiceCommand({
          args: [{ command: laterCommand }],
          traceContext: null,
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
    expect((await incumbentRepo.catchupCommands(3)).result._tag).toBe(
      'Success',
    );
    expect(await queryProfiles(organization)).toMatchObject({
      _tag: 'Success',
      rows: allRows,
    });
    const frozenAssignments = await assignments();

    // 3 — Resume the fixed obligation after eviction through the scheduled alarm and commit.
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
        success: {
          id: frozenAssignments[1]!.id,
          sourceIndex: 1,
          outcome: { _tag: 'Success' },
        },
      });
      expect((await evaluated(3)).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'aggregate-committed-result-missing' },
      });
      expect(await queryProfiles(successor)).toMatchObject(refused);
      await expect(gateway.getAggregateApi(candidateAddress)).rejects.toThrow(
        'owner-release-not-ready',
      );
      const { attempts, registrationSpy } = observeNamedRegistration();
      try {
        await expect(
          async () => await consumer.readReleaseApi('profiles', 'all'),
        ).rejects.toThrow('owner-release-not-ready');
      } finally {
        registrationSpy.mockRestore();
      }
      expect(attempts).toMatchObject([
        {
          registration: {
            release: successor,
            repoType: 'AggregateVersionRepo',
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
      expect(await incumbentNamed.profiles!('all')).toMatchObject({
        _tag: 'Success',
        success: allRows,
      });
      const beforeAlarmRefusal = await progress();
      expect(beforeAlarmRefusal).toMatchObject({
        admittedThroughIndex: 3,
        finalizedThroughIndex: 3,
      });
      expect(
        (
          await api.executeSystemAggregateCommand({
            args: [{ command }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject(refused);
      expect(await progress()).toEqual(beforeAlarmRefusal);
      expect(await queryProfiles(organization)).toMatchObject({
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
    expect(await readinessState()).toEqual({
      pending: undefined,
      releaseGrant: 'ready',
      instanceGrant: 'ready',
    });
    expect(coldWakes.toSorted()).toEqual(['acme', 'atlas']);
    expect(effectiveEnrollments).toHaveLength(2);
    expect(enrollmentRequests.toSorted()).toEqual(['acme', 'atlas']);
    expect(atlasCatchupAttempts).toEqual([
      ownerInitializationId(before.pending),
    ]);
    expect(atlasEvaluations).toEqual(completedAtlasEvaluations);
    expect(await checkpoints(checkpointPrefix)).toEqual([]);
    expect(
      await runInDurableObject(catalog(), (_, { storage: { kv } }) =>
        kv.get(selectionReadinessKey(successor, 'atlas')),
      ),
    ).toBe('ready');
    expect((await evaluated(2)).result).toMatchObject({
      _tag: 'Success',
      success: {
        id: frozenAssignments[1]!.id,
        sourceIndex: 1,
        outcome: { _tag: 'Success' },
      },
    });
    expect((await evaluated(3)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });
    expect(await queryProfiles(successor)).toMatchObject({
      _tag: 'Success',
      rows: requiredRows,
    });
    const candidateNamed = await gateway.getAggregateApi(candidateAddress);
    const namedPins: ReturnType<typeof registeredReleaseUses> = [];
    await runInDurableObject(catalog(), (_, { storage: { kv } }) => {
      const put = kv.put.bind(kv);
      vi.spyOn(kv, 'put').mockImplementation((key, value) => {
        put(key, value);
        if (key.startsWith('releaseUse/')) {
          namedPins.push(
            ...registeredReleaseUses(kv, successor).filter(
              use =>
                use.repoType === 'AggregateVersionRepo' &&
                use.repoName === consumerName,
            ),
          );
        }
      });
    });
    expect(await candidateNamed.profiles!('all')).toMatchObject({
      _tag: 'Success',
      success: requiredRows,
    });
    expect(await consumer.readReleaseApi('profiles', 'all')).toMatchObject({
      _tag: 'Success',
      success: requiredRows,
    });
    expect(namedPins).toMatchObject([
      {
        release: successor,
        repoType: 'AggregateVersionRepo',
        repoName: consumerName,
        durableObjectId: local().id.toString(),
      },
      {
        release: successor,
        repoType: 'AggregateVersionRepo',
        repoName: consumerName,
        durableObjectId: local().id.toString(),
      },
    ]);
    expect(namedPins[0]?.registrationId).not.toBe(namedPins[1]?.registrationId);
    expect(await appPins()).toEqual([]);
    expect(await queryProfiles(organization)).toMatchObject({
      _tag: 'Success',
      rows: allRows,
    });
    expect((await evaluated(3)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });

    // 4 — Admit position 4 while position 3 remains held, and inspect the real Session use pin.
    const deliveryTime = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(deliveryTime);
    const authored = api
      .executeSystemAggregateCommand({
        args: [{ command }],
        traceContext: null,
      })
      .then(
        ({ result }) => result,
        (error: unknown) => ({ _tag: 'InvocationRejected' as const, error }),
      );
    await expect.poll(progress).toMatchObject({
      admittedThroughIndex: 4,
      finalizedThroughIndex: 3,
    });
    expect((await evaluated(4)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });
    expect(await authored).toMatchObject({
      _tag: 'InvocationRejected',
      error: {
        message: expect.stringContaining('insert into "materializationHead"'),
      },
    });
    const admitted = await runInDurableObject(chain, ({ db, schema }) =>
      db
        .select()
        .from(schema.commands)
        .all()
        .find(row => row.aggregateIndex === 4),
    );
    expect(admitted).toMatchObject({
      id: expect.stringMatching(/^cmd_/),
      aggregateIndex: 4,
      aggregateVersion: 2,
      origin: 'direct',
      commandName: 'addTeamMember',
      payload: command.payload,
    });
    assert(admitted);

    const pinsBeforeFinalized = namedPins.length;
    const refusedBeforeFinalized = (
      await local().materializationFaultState()
    ).refused.filter(index => index === 3).length;
    await expect(
      async () => await consumer.readReleaseApi('profiles', 'all', 'finalized'),
    ).rejects.toThrow('insert into "materializationHead"');
    expect(
      (await local().materializationFaultState()).refused.filter(
        index => index === 3,
      ).length,
    ).toBeGreaterThan(refusedBeforeFinalized);
    expect(namedPins).toHaveLength(pinsBeforeFinalized + 1);
    expect(await appPins()).toEqual([]);
    expect(await progress()).toMatchObject({
      admittedThroughIndex: 4,
      finalizedThroughIndex: 3,
    });

    const previousIncarnation = (await local().materializationFaultState())
      .incarnation;
    await evictDurableObject(local());
    const cold = await local().materializationFaultState();
    expect(cold.incarnation).not.toBe(previousIncarnation);

    const pin = {
      release: successor,
      repoType: 'AggregateVersionRepo',
      repoName: consumerName,
      durableObjectId: local().id.toString(),
    };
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
            preparedAtRegistration = (await local().materializationFaultState())
              .prepared;
          }
          return registerUse.call(this, registration, hosted);
        },
      );
    const viewer = await authenticateViewer(successor, key.aggregateId);
    const heldAdmission = viewer.access.openSession(viewer.sessionRequest);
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
            reads: [{ method: 'authorizeAggregateSession', count: 1 }],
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
          args: [],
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
    expect(await progress()).toMatchObject({
      admittedThroughIndex: 4,
      finalizedThroughIndex: 3,
    });

    // 5 — Recover the finalized prefix, then finalize the original admitted command.
    await local().holdMaterialization([]);
    const retainedSession = await viewer.access.openSession(
      viewer.sessionRequest,
    );
    expect((await retainedSession.getSnapshot(snapshot)).result).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: 3 },
    });

    expect((await evaluated(3)).result).toMatchObject({
      _tag: 'Success',
      success: {
        id: frozenAssignments[2]!.id,
        sourceIndex: 2,
        outcome: { _tag: 'Success' },
      },
    });
    expect((await evaluated(4)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });
    expect(
      await consumer.readReleaseApi('profiles', 'all', 'finalized'),
    ).toMatchObject({ _tag: 'Success', success: allRows });
    expect(await progress()).toMatchObject({
      admittedThroughIndex: 4,
      finalizedThroughIndex: 3,
    });
    expect(await appPins()).toEqual([]);
    // AggregateChain caches the failed delivery until its one-second retry deadline.
    clock.mockReturnValue(deliveryTime + 1_001);
    expect((await chain.executeCommandsThrough(4)).result._tag).toBe('Success');
    expect(await progress()).toMatchObject({
      admittedThroughIndex: 4,
      finalizedThroughIndex: 4,
    });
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
        aggregateIndex: 4,
        aggregateVersion: admitted.aggregateVersion,
        origin: admitted.origin,
        commandName: admitted.commandName,
        contractVersion: admitted.contractVersion,
        payload: admitted.payload,
      },
    ]);
    const memberRead = prepareReadQuery(
      makeQueryDbVersion(runtime).findMany(membershipV1),
    );
    const membership = (
      await api.executeAggregateQuery({
        args: [
          { ...successor, aggregateId: key.aggregateId, ...memberRead.request },
        ],
        traceContext: null,
      })
    ).result;
    assert(membership._tag === 'Success');
    expect(memberRead.mapRows(membership.success.rows)).toMatchObject([
      { id: 'mem_member-after-grant', userId: 'member-after-grant' },
    ]);
    expect((await evaluated(4)).result).toMatchObject({
      _tag: 'Success',
      success: {
        id: admitted.id,
        commandName: 'addTeamMember',
        outcome: { _tag: 'Success' },
      },
    });
    expect(await queryProfiles(successor)).toMatchObject({
      _tag: 'Success',
      rows: allRows,
    });
    expect(await candidateNamed.profiles!('all')).toMatchObject({
      _tag: 'Success',
      success: allRows,
    });
    expect((await retainedSession.getSnapshot(snapshot)).result).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: 4 },
    });
    expect(await consumer.readReleaseApi('profiles', 'all')).toMatchObject({
      _tag: 'Success',
      success: allRows,
    });
    expect(await appPins()).toEqual([]);
  } finally {
    startup.mockRestore();
    enrolled.mockRestore();
    gate.resolve();
    recovery.resolve();
    Reflect.set(env, subscriber, owner);
    Reflect.set(env, atlasOwnerBinding, atlasOwner);
    Reflect.set(env, atlasPredecessorBinding, atlasPredecessorOwner);
  }
}

/*
 * 1. Start with the incumbent and retain its application capabilities.
 * 2. Interrupt Acme after Atlas finishes and verify pending refusals.
 * 3. Recover the original bound through the chosen alarm/commit schedule.
 * 4. Admit position 4 while Session freshness still owes position 3.
 * 5. Recover the finalized prefix and execute the original command exactly once.
 */
it.each([
  { schedule: 'overlapping alarm and commit', waitForAlarm: false },
  { schedule: 'alarm completes before commit retry', waitForAlarm: true },
])(
  'Users → Organization retains the hosted obligation across both evictions and activates with an unapplied suffix ($schedule)',
  verifyHostedRecovery,
  30_000,
);

/*
 * 1. Activate existing Organizations and record cold enrollment.
 * 2. Hold an owner reply from the original Beacon first use.
 * 3. Advance the hosted generation and overlap Beacon requests.
 * 4. Recover the interrupted work and verify the required V2 evaluation gates access.
 * 5. Complete Beacon and verify independent propagation to Acme and Beacon.
 */
it.each(['publisher catch-up', 'release evaluation'] as const)(
  'refuses an obsolete %s reply after hosted reuse advances the serving order',
  async window => {
    // 1 — Activate the existing Organizations and observe their cold enrollment.
    await manualCatalogAlarm();
    const systemId = getInstanceSystemId();
    const incumbent = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
    const initial = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
    const modules = pins.map(({ release, buildSha256 }) => ({
      release,
      buildSha256,
    }));
    expect(
      await deploy({
        action: 'begin',
        ...incumbent,
        spec: baseline,
        modules: incumbentPins.map(({ release, buildSha256 }) => ({
          release,
          buildSha256,
        })),
        expectedServingOrder: 0,
        expectedCatalogOrder: 0,
      }),
    ).toMatchObject({ status: 'ready' });
    const existingIds = ['acme', 'atlas'];
    for (const aggregateId of existingIds) {
      expect(
        (
          await catalog().registerAggregate({
            aggregateName: 'organization',
            aggregateId,
          })
        ).result._tag,
      ).toBe('Success');
    }
    const coldWakes: string[] = [];
    const enrollmentRequests: string[] = [];
    const enrollmentWrites: { aggregateId: string; version: number }[] = [];
    const { onRepoStartup, enrollAggregateReleases } = AggregateChain.prototype;
    const startup = vi
      .spyOn(AggregateChain.prototype, 'onRepoStartup')
      .mockImplementation(function (this: AggregateChain) {
        if (this.key.aggregateName === 'organization') {
          coldWakes.push(this.key.aggregateId);
        }
        return onRepoStartup.call(this);
      });
    const enroll = vi
      .spyOn(AggregateChain.prototype, 'enrollAggregateReleases')
      .mockImplementation(function (this: AggregateChain) {
        if (this.key.aggregateName === 'organization') {
          enrollmentRequests.push(this.key.aggregateId);
        }
        return enrollAggregateReleases.call(this);
      });
    for (const aggregateId of existingIds) {
      const key = { systemId, ...organization, aggregateId };
      const chain = Effect.runSync(AggregateChain.getRepo({ key }));
      await observeReplayEnrollment(chain, version => {
        enrollmentWrites.push({ aggregateId, version });
      });
    }
    expect(
      await deploy({ action: 'commit', ...incumbent, pins: incumbentPins }),
    ).toMatchObject({
      outcome: 'activated',
      servingOrder: 1,
    });
    expect(coldWakes.toSorted()).toEqual(existingIds);
    expect(enrollmentRequests.toSorted()).toEqual(existingIds);
    expect(enrollmentWrites).toHaveLength(2);
    expect(enrollmentWrites).toEqual(
      expect.arrayContaining(
        existingIds.map(aggregateId => ({ aggregateId, version: 1 })),
      ),
    );
    for (const aggregateId of existingIds) {
      const chain = Effect.runSync(
        AggregateChain.getRepo({
          key: { systemId, ...organization, aggregateId },
        }),
      );
      await runInDurableObject(chain, (_, { storage: { sql } }) => {
        vi.mocked(sql.exec).mockRestore();
      });
    }
    startup.mockRestore();
    enroll.mockRestore();
    expect(
      await deploy({
        action: 'begin',
        ...initial,
        spec: candidate,
        modules,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
      }),
    ).toMatchObject({ status: 'ready' });
    expect(await deploy({ action: 'commit', ...initial, pins })).toMatchObject({
      outcome: 'activated',
      servingOrder: 2,
    });
    const registered = await runInDurableObject(catalog(), ({ db, schema }) =>
      db.select().from(schema.aggregates).all(),
    );
    expect(
      registered
        .filter(row => row.aggregateName === 'organization')
        .map(row => row.aggregateId)
        .sort(),
    ).toEqual(existingIds);
    for (const aggregateId of existingIds) {
      const key = { systemId, ...organization, aggregateId };
      const chain = Effect.runSync(AggregateChain.getRepo({ key }));
      const subscribers = await runInDurableObject(chain, ({ db, schema }) =>
        db.select().from(schema.replaySubscribers).all(),
      );
      expect(subscribers.map(row => row.aggregateVersion).sort()).toEqual([
        1, 2,
      ]);
      const [assignment] = await rows(chain, 'selectionAssignments');
      expect(assignment).toMatchObject({ sourceIndex: 0, destinationIndex: 1 });
      for (const release of [organization, successor]) {
        const repo = await Effect.runPromise(
          getAggregateVersionRepo({ key: { ...key, ...release } }),
        );
        expect(
          (await repo.readEvaluatedCommand({ aggregateIndex: 1 })).result,
        ).toMatchObject({
          _tag: 'Success',
          success: { id: assignment!.id, outcome: { _tag: 'Success' } },
        });
      }
    }
    const originalServing = {
      catalogOrder: 2,
      servingOrder: 2,
      servingAttemptId: initial.attemptId,
    };
    expect(await deploy({ action: 'read' })).toMatchObject(originalServing);
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
    assert(zerospinSecretKey);
    const api = await gateway.getSystemApi({ zerospinSecretKey });
    const read = prepareReadQuery(
      makeQueryDbVersion(system.aggregates.organization.releases[2]).findMany(
        profile,
        { orderBy: { id: 'asc' } },
      ),
    );
    const acme = { ...successor, aggregateId: 'acme' };
    const beacon = { ...successor, aggregateId: 'beacon' };
    const beaconPredecessor = { ...beacon, ...organization };
    const beaconKey = { systemId, ...beacon };
    const chain = Effect.runSync(AggregateChain.getRepo({ key: beaconKey }));
    const beaconEnrollments: number[] = [];
    const beaconRequests: string[] = [];
    const beaconColdWakes: string[] = [];
    await observeReplayEnrollment(chain, version =>
      beaconEnrollments.push(version),
    );
    vi.spyOn(AggregateChain.prototype, 'onRepoStartup').mockImplementation(
      function (this: AggregateChain) {
        if (this.key.aggregateId === beacon.aggregateId) {
          beaconColdWakes.push(this.key.aggregateId);
        }
        return onRepoStartup.call(this);
      },
    );
    vi.spyOn(
      AggregateChain.prototype,
      'enrollAggregateReleases',
    ).mockImplementation(function (this: AggregateChain) {
      if (this.key.aggregateId === beacon.aggregateId) {
        beaconRequests.push(this.key.aggregateId);
      }
      return enrollAggregateReleases.call(this);
    });
    const grantKey = selectionReadinessKey(successor, beacon.aggregateId);
    const predecessorGrantKey = selectionReadinessKey(
      organization,
      beacon.aggregateId,
    );
    const instanceGrant = (key = grantKey) =>
      runInDurableObject(catalog(), (_, { storage: { kv } }) => kv.get(key));
    expect(await instanceGrant()).toBeUndefined();
    expect(
      (
        await api.executeAggregateQuery({
          args: [{ ...acme, ...read.request }],
          traceContext: null,
        })
      ).result._tag,
    ).toBe('Success');

    const bindingName = getOwnerReleaseBindingName(users);
    const owner = env[bindingName];
    assert(owner);
    const consumerBindingName = getOwnerReleaseBindingName(successor);
    const consumerOwner = env[consumerBindingName];
    assert(consumerOwner);
    const oldReply = Promise.withResolvers<void>();
    const currentReply = Promise.withResolvers<void>();
    let interruptCurrent = true;
    const publisher = await Effect.runPromise(
      getServiceVersionRepo({ key: { systemId, ...users } }),
    );
    const beaconSubscription = async () =>
      (await rows(publisher, 'subscriptions')).filter(
        row => row.aggregateId === beacon.aggregateId,
      );
    expect(await beaconSubscription()).toEqual([]);
    const beaconSubscriptionRequests: {
      version: number;
      initializationId?: string;
    }[] = [];
    const captures: { id: string; through: number; bindingVersion: number }[] =
      [];
    let oldReplyHeld = false;
    const beaconCatchups: {
      through: number | undefined;
      succeeded: boolean | undefined;
    }[] = [];
    const evaluationRouting = new Proxy(consumerOwner, {
      get(binding, method) {
        if (method === 'catchupAggregateCommands') {
          const catchup: typeof consumerOwner.catchupAggregateCommands = async (
            key,
            through,
          ) => {
            if (key.aggregateId !== beacon.aggregateId) {
              return binding.catchupAggregateCommands(key, through);
            }
            const attempt: (typeof beaconCatchups)[number] = {
              through,
              succeeded: undefined,
            };
            beaconCatchups.push(attempt);
            try {
              const reply = await binding.catchupAggregateCommands(
                key,
                through,
              );
              attempt.succeeded = reply.result._tag === 'Success';
              return reply;
            } catch (error) {
              attempt.succeeded = false;
              throw error;
            }
          };
          return catchup;
        }
        if (method === 'readAggregateEvaluatedCommand') {
          const readEvaluation: typeof consumerOwner.readAggregateEvaluatedCommand =
            async (key, position) => {
              const reply = await binding.readAggregateEvaluatedCommand(
                key,
                position,
              );
              if (
                window === 'release evaluation' &&
                !oldReplyHeld &&
                key.aggregateId === beacon.aggregateId &&
                position.aggregateIndex === 1 &&
                reply.result._tag === 'Success'
              ) {
                oldReplyHeld = true;
                await oldReply.promise;
              }
              return reply;
            };
          return readEvaluation;
        }
        return forwardOwnerMethod(binding, method);
      },
    });
    const routing = new Proxy(owner, {
      get(binding, method) {
        if (method === 'subscribeServiceSelection') {
          const subscribe: typeof owner.subscribeServiceSelection = async (
            source,
            input,
          ) => {
            if (input.binding.aggregateId === beacon.aggregateId) {
              beaconSubscriptionRequests.push({
                version: input.binding.aggregateVersion,
                ...(input.initializationId === undefined
                  ? {}
                  : { initializationId: input.initializationId }),
              });
            }
            return binding.subscribeServiceSelection(source, input);
          };
          return subscribe;
        }
        if (method === 'catchupServiceSelection') {
          const catchup: typeof owner.catchupServiceSelection = async (
            source,
            input,
            lifetime,
          ) => {
            const reply = await binding.catchupServiceSelection(
              source,
              input,
              lifetime,
            );
            if (
              input.binding.aggregateId === beacon.aggregateId &&
              input.initializationId &&
              reply.result._tag === 'Success'
            ) {
              captures.push({
                id: input.initializationId,
                through: reply.result.success,
                bindingVersion: input.binding.aggregateVersion,
              });
              if (captures.length === 1) {
                if (window === 'publisher catch-up') {
                  oldReplyHeld = true;
                  await oldReply.promise;
                }
              } else if (interruptCurrent) {
                await currentReply.promise;
                throw new Error('test Beacon publisher reply interrupted');
              }
            }
            return reply;
          };
          return catchup;
        }
        return forwardOwnerMethod(binding, method);
      },
    });
    Reflect.set(env, bindingName, routing);
    Reflect.set(env, consumerBindingName, evaluationRouting);
    try {
      // 2 — Hold the successful owner reply for the obsolete Beacon generation.
      const obsolete = api.executeAggregateQuery({
        args: [{ ...beacon, ...read.request }],
        traceContext: null,
      });
      await expect.poll(() => oldReplyHeld).toBe(true);
      expect(captures).toHaveLength(1);
      const firstUseId = (order: number, key = grantKey) =>
        JSON.stringify([
          'first-use',
          key,
          candidate.hash,
          2,
          order,
          initial.attemptId,
        ]);
      expect(captures[0]).toEqual({
        id: firstUseId(2),
        through: 0,
        bindingVersion: 1,
      });
      const [firstEnrollment, ...otherEnrollments] = await beaconSubscription();
      expect(firstEnrollment).toMatchObject({
        subscriberId: expect.any(Number),
        aggregateVersion: 1,
        enrolledAt: 0,
      });
      expect(otherEnrollments).toEqual([]);
      expect(await instanceGrant()).toBeUndefined();

      // 3 — Advance the hosted generation and overlap first-use requests for Beacon.
      const replacement = {
        attemptId: crypto.randomUUID(),
        acceptanceOrder: 3,
      };
      expect(
        await deploy({
          action: 'begin',
          ...replacement,
          spec: candidate,
          modules,
          expectedServingOrder: 2,
          expectedCatalogOrder: 2,
        }),
      ).toMatchObject({ status: 'ready' });
      expect(
        await deploy({ action: 'commit', ...replacement, pins }),
      ).toMatchObject({
        outcome: 'reused',
        servingOrder: 3,
        servingAttemptId: initial.attemptId,
      });
      expect(await deploy({ action: 'read' })).toMatchObject({
        ...originalServing,
        servingOrder: 3,
      });

      const beaconRepo = env.HOSTED_SELECTION_CONSUMER.getByName(
        Effect.runSync(aggregateVersionRepoNameUtils.makeName(beaconKey)),
      );
      await beaconRepo.holdMaterialization([2, 3]);
      const command = Effect.runSync(
        prepareSystemServiceCommand(system.services.users.releases[1], {
          contractName: 'saveProfiles',
          payload: {
            organizationId: beacon.aggregateId,
            suffix: '-replacement',
          },
        }),
      );
      expect(
        (
          await api.executeServiceCommand({
            args: [{ command }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      const current = api
        .executeAggregateQuery({
          args: [{ ...beacon, ...read.request }],
          traceContext: null,
        })
        .then(
          reply => ({ reply }),
          (error: unknown) => ({ error }),
        );
      await expect.poll(() => captures.length).toBe(2);
      expect(captures[1]).toEqual({
        id: firstUseId(3),
        through: 1,
        bindingVersion: 1,
      });
      const concurrent = api
        .executeAggregateQuery({
          args: [{ ...beaconPredecessor, ...read.request }],
          traceContext: null,
        })
        .then(
          reply => ({ reply }),
          (error: unknown) => ({ error }),
        );
      await expect.poll(() => captures.length).toBe(3);
      expect(captures[2]).toEqual({
        id: firstUseId(3, predecessorGrantKey),
        through: 1,
        bindingVersion: 1,
      });
      expect(await instanceGrant(predecessorGrantKey)).toBeUndefined();
      const originalAssignments = await rows(chain, 'selectionAssignments');
      expect(originalAssignments).toMatchObject([
        {
          sourceIndex: 0,
          destinationIndex: 1,
          id: expect.stringMatching(/^cmd_/),
        },
        {
          sourceIndex: 1,
          destinationIndex: 2,
          id: expect.stringMatching(/^cmd_/),
        },
      ]);
      oldReply.resolve();
      expect((await obsolete).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-not-ready' },
      });
      expect(await instanceGrant()).toBeUndefined();
      const acmeCommand = Effect.runSync(
        prepareSystemAggregateCommand(
          system.aggregates.organization.releases[2],
          {
            aggregateId: acme.aggregateId,
            contractName: 'addTeamMember',
            payload: { userId: 'member-during-beacon-recovery' },
          },
        ),
      );
      expect(
        (
          await api.executeSystemAggregateCommand({
            args: [{ command: acmeCommand }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      expect(
        (
          await api.executeAggregateQuery({
            args: [{ ...acme, ...read.request }],
            traceContext: null,
          })
        ).result._tag,
      ).toBe('Success');

      currentReply.resolve();
      const lostReply = {
        reply: {
          result: {
            _tag: 'Failure',
            failure: { code: 'zerospin-deployment-system-repo-unavailable' },
          },
        },
      };
      expect(await current).toMatchObject(lostReply);
      expect(await concurrent).toMatchObject(lostReply);
      expect(await instanceGrant()).toBeUndefined();
      expect(await instanceGrant(predecessorGrantKey)).toBeUndefined();

      const later = Effect.runSync(
        prepareSystemServiceCommand(system.services.users.releases[1], {
          contractName: 'saveProfiles',
          payload: {
            organizationId: beacon.aggregateId,
            suffix: '-while-recovering',
          },
        }),
      );
      expect(
        (
          await api.executeServiceCommand({
            args: [{ command: later }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      await expect
        .poll(() => rows(chain, 'selectionAssignments'))
        .toMatchObject([
          ...originalAssignments,
          { sourceIndex: 2, destinationIndex: 3 },
        ]);
      expect((await chain.executeCommandsThrough(3)).result._tag).toBe(
        'Success',
      );
      const acmeProfiles = Effect.runSync(
        prepareSystemServiceCommand(system.services.users.releases[1], {
          contractName: 'saveProfiles',
          payload: { organizationId: acme.aggregateId, suffix: '-independent' },
        }),
      );
      expect(
        (
          await api.executeServiceCommand({
            args: [{ command: acmeProfiles }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      const acmeKey = { systemId, ...acme };
      const acmeChain = Effect.runSync(
        AggregateChain.getRepo({ key: acmeKey }),
      );
      await expect
        .poll(() => rows(acmeChain, 'selectionAssignments'))
        .toContainEqual(
          expect.objectContaining({ sourceIndex: 3, destinationIndex: 3 }),
        );
      expect((await acmeChain.executeCommandsThrough(3)).result._tag).toBe(
        'Success',
      );
      const acmeRepo = await Effect.runPromise(
        getAggregateVersionRepo({ key: acmeKey }),
      );
      expect((await acmeRepo.catchupCommands(3)).result._tag).toBe('Success');
      const acmeRead = (
        await api.executeAggregateQuery({
          args: [{ ...acme, ...read.request }],
          traceContext: null,
        })
      ).result;
      assert(acmeRead._tag === 'Success');
      expect(read.mapRows(acmeRead.success.rows)).toMatchObject([
        { id: 'pro_alice-independent', username: 'Alice' },
        { id: 'pro_bob-independent', username: 'Bob' },
      ]);

      // 4 — Recover enrollment and keep Beacon V2 closed while its required evaluation is held.
      await evictDurableObject(beaconRepo);
      await evictDurableObject(catalog());
      await manualCatalogAlarm();
      const pending = () =>
        runInDurableObject(catalog(), (_, { storage: { kv } }) =>
          [...kv.list({ prefix: 'pending-selection-enrollment/' })].filter(
            ([key]) => key.includes('"beacon"'),
          ),
        );
      expect(await pending()).toHaveLength(1);
      expect(await runDurableObjectAlarm(catalog())).toBe(true);
      await expect.poll(pending).toEqual([]);
      interruptCurrent = false;
      const successorEvaluation = await Effect.runPromise(
        getAggregateVersionRepo({ key: beaconKey }),
      );
      const predecessorRead = (
        await api.executeAggregateQuery({
          args: [{ ...beaconPredecessor, ...read.request }],
          traceContext: null,
        })
      ).result;
      assert(predecessorRead._tag === 'Success');
      expect(read.mapRows(predecessorRead.success.rows)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'pro_alice-replacement' }),
          expect.objectContaining({ id: 'pro_bob-replacement' }),
        ]),
      );
      expect(await instanceGrant(predecessorGrantKey)).toBe('ready');
      const beforeAlarmReplay = (
        await beaconRepo.materializationFaultState()
      ).refused.filter(index => index === 2).length;
      const beforeCatchup = beaconCatchups.length;
      // Replay may advance the ready V1 while V2 still owes its fixed bound.
      const replayAt = Date.now() + 1_001;
      const replayClock = vi.spyOn(Date, 'now').mockReturnValue(replayAt);
      try {
        expect(await runDurableObjectAlarm(chain)).toBe(true);
        await expect
          .poll(
            async () =>
              (await beaconRepo.materializationFaultState()).refused.filter(
                index => index === 2,
              ).length,
          )
          .toBeGreaterThan(beforeAlarmReplay);
      } finally {
        replayClock.mockRestore();
      }
      const [, , laterAssignment] = await rows(chain, 'selectionAssignments');
      assert(laterAssignment);
      const predecessor = await Effect.runPromise(
        getAggregateVersionRepo({ key: { ...beaconKey, ...organization } }),
      );
      await expect
        .poll(
          async () =>
            (await predecessor.readEvaluatedCommand({ aggregateIndex: 3 }))
              .result,
        )
        .toMatchObject({
          _tag: 'Success',
          success: { id: laterAssignment.id, outcome: { _tag: 'Success' } },
        });
      const laterPredecessorRead = (
        await api.executeAggregateQuery({
          args: [{ ...beaconPredecessor, ...read.request }],
          traceContext: null,
        })
      ).result;
      assert(laterPredecessorRead._tag === 'Success');
      const laterPredecessorRows = read.mapRows(
        laterPredecessorRead.success.rows,
      );
      expect(laterPredecessorRows).toMatchObject([
        { id: 'pro_alice-replacement', username: 'Alice' },
        { id: 'pro_alice-while-recovering', username: 'Alice' },
        { id: 'pro_bob-replacement', username: 'Bob' },
        { id: 'pro_bob-while-recovering', username: 'Bob' },
      ]);
      const requiredProfiles = ['pro_alice-replacement', 'pro_bob-replacement'];
      expect(
        laterPredecessorRows.filter(row => requiredProfiles.includes(row.id)),
      ).toEqual(
        read
          .mapRows(predecessorRead.success.rows)
          .filter(row => requiredProfiles.includes(row.id)),
      );
      const beforeRequiredReplay = (
        await beaconRepo.materializationFaultState()
      ).refused.filter(index => index === 2).length;
      expect(
        (
          await api.executeAggregateQuery({
            args: [{ ...beacon, ...read.request }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'zerospin-deployment-system-repo-unavailable' },
      });
      expect(await instanceGrant()).toBeUndefined();
      expect(
        (await beaconRepo.materializationFaultState()).refused.filter(
          index => index === 2,
        ).length,
      ).toBeGreaterThan(beforeRequiredReplay);
      // AggregateChain can also push the finalized suffix on its own alarm.
      // Count only the readiness pull to prove this query reached the held replay.
      expect(beaconCatchups.slice(beforeCatchup)).toEqual([
        { through: 2, succeeded: false },
      ]);
      expect(
        (await successorEvaluation.readEvaluatedCommand({ aggregateIndex: 2 }))
          .result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'aggregate-committed-result-missing' },
      });
      expect(
        (
          await api.executeAggregateQuery({
            args: [{ ...acme, ...read.request }],
            traceContext: null,
          })
        ).result._tag,
      ).toBe('Success');

      // 5 — Finish both Beacon releases through their fixed bounds, then verify ordinary propagation.
      await beaconRepo.holdMaterialization([3]);
      const [v2, v1] = await Promise.all([
        api.executeAggregateQuery({
          args: [{ ...beacon, ...read.request }],
          traceContext: null,
        }),
        api.executeAggregateQuery({
          args: [{ ...beaconPredecessor, ...read.request }],
          traceContext: null,
        }),
      ]);
      expect(captures.slice(3)).toEqual(
        expect.arrayContaining([captures[1], captures[2]]),
      );
      assert(v2.result._tag === 'Success');
      assert(v1.result._tag === 'Success');
      expect(v2.result.success.compilerVersion).toBe(read.compilerVersion);
      expect(v2.result.success.layout).toEqual(read.layout);
      const required = [
        { id: 'pro_alice-replacement', username: 'Alice' },
        { id: 'pro_bob-replacement', username: 'Bob' },
      ];
      expect(read.mapRows(v2.result.success.rows)).toMatchObject(required);
      expect(read.mapRows(v1.result.success.rows)).toEqual(
        laterPredecessorRows,
      );
      expect(await instanceGrant(predecessorGrantKey)).toBe('ready');
      expect(await instanceGrant()).toBe('ready');
      const evaluated = await Effect.runPromise(
        getAggregateVersionRepo({ key: beaconKey }),
      );
      for (const repo of [evaluated, predecessor]) {
        expect(
          (await repo.readEvaluatedCommand({ aggregateIndex: 2 })).result,
        ).toMatchObject({
          _tag: 'Success',
          success: {
            id: originalAssignments[1]!.id,
            outcome: { _tag: 'Success' },
          },
        });
      }
      expect(
        (await evaluated.readEvaluatedCommand({ aggregateIndex: 3 })).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'aggregate-committed-result-missing' },
      });
      await beaconRepo.holdMaterialization([]);
      expect((await evaluated.catchupCommands(3)).result._tag).toBe('Success');
      expect(
        (await evaluated.readEvaluatedCommand({ aggregateIndex: 3 })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { sourceIndex: 2, outcome: { _tag: 'Success' } },
      });
      expect(await rows(chain, 'selectionAssignments')).toMatchObject([
        ...originalAssignments,
        { sourceIndex: 2, destinationIndex: 3 },
      ]);
      expect(beaconEnrollments.toSorted()).toEqual([1, 2]);
      expect(beaconColdWakes).toEqual(['beacon']);
      expect(beaconRequests).toEqual([]);
      expect(
        beaconSubscriptionRequests.map(request => request.version),
      ).toEqual(Array(beaconSubscriptionRequests.length).fill(1));
      expect(beaconSubscriptionRequests).toContainEqual({ version: 1 });
      expect(beaconSubscriptionRequests).toEqual(
        expect.arrayContaining([
          { version: 1, initializationId: firstUseId(3) },
          { version: 1, initializationId: firstUseId(3, predecessorGrantKey) },
        ]),
      );
      expect(await beaconSubscription()).toMatchObject([
        {
          subscriberId: firstEnrollment?.subscriberId,
          aggregateVersion: 1,
          enrolledAt: 0,
        },
      ]);

      for (const [instance, destination, suffix] of [
        [beacon, chain, '-after-recovery-beacon'],
        [acme, acmeChain, '-after-recovery-acme'],
      ] as const) {
        const command = Effect.runSync(
          prepareSystemServiceCommand(system.services.users.releases[1], {
            contractName: 'saveProfiles',
            payload: { organizationId: instance.aggregateId, suffix },
          }),
        );
        expect(
          (
            await api.executeServiceCommand({
              args: [{ command }],
              traceContext: null,
            })
          ).result,
        ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
        await expect
          .poll(() => rows(destination, 'selectionAssignments'))
          .toContainEqual(expect.objectContaining({ destinationIndex: 4 }));
        expect((await destination.executeCommandsThrough(4)).result._tag).toBe(
          'Success',
        );
      }
      // The deliberate replay refusal can leave a one-second cooldown
      // after index 4 finalizes. Run AggregateChain's real recovery alarm
      // past that deadline before testing ordinary reads.
      const deliveryTime = Math.max(Date.now(), replayAt);
      const deliveryClock = vi
        .spyOn(Date, 'now')
        .mockReturnValue(deliveryTime + 1_001);
      try {
        await runDurableObjectAlarm(chain);
        await runDurableObjectAlarm(acmeChain);
      } finally {
        deliveryClock.mockRestore();
      }
      for (const [instance, expectedIds] of [
        [
          beacon,
          [
            'pro_alice-after-recovery-beacon',
            'pro_alice-replacement',
            'pro_alice-while-recovering',
            'pro_bob-after-recovery-beacon',
            'pro_bob-replacement',
            'pro_bob-while-recovering',
          ],
        ],
        [
          acme,
          [
            'pro_alice-after-recovery-acme',
            'pro_alice-independent',
            'pro_bob-after-recovery-acme',
            'pro_bob-independent',
          ],
        ],
      ] as const) {
        await expect
          .poll(async () => {
            const { result } = await api.executeAggregateQuery({
              args: [{ ...instance, ...read.request }],
              traceContext: null,
            });
            assert(result._tag === 'Success');
            return read.mapRows(result.success.rows).map(row => row.id);
          })
          .toEqual(expectedIds);
      }
      expect(await deploy({ action: 'read' })).toMatchObject({
        ...originalServing,
        servingOrder: 3,
      });
    } finally {
      oldReply.resolve();
      currentReply.resolve();
      Reflect.set(env, bindingName, owner);
      Reflect.set(env, consumerBindingName, consumerOwner);
    }
  },
  30_000,
);

// 1. Accept both releases and establish a connected checkpoint.
// 2. Hold the next subscription update and check the retained Session.
// 3. Resume the Session and verify that a private command cannot append.
it('withholds a retained Organization Session during a post-grant Users update', async () => {
  // 1 — Accept both releases and establish a connected checkpoint.
  await manualCatalogAlarm();
  await acceptInitialHostedCatalog(
    baseline,
    incumbentPins,
    organization.aggregateName,
    ['acme'],
  );
  await acceptHostedSuccessor(candidate, pins);
  const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
  assert(zerospinSecretKey);
  const gateway = new GatewayApi(
    Layer.succeed(GatewayRequest, { signal: undefined }),
  );
  const api = await gateway.getSystemApi({ zerospinSecretKey });
  const key = {
    systemId: getInstanceSystemId(),
    ...successor,
    aggregateId: 'acme',
  };
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  const consumer = await Effect.runPromise(getAggregateVersionRepo({ key }));
  const local = env.HOSTED_SELECTION_CONSUMER.getByName(
    Effect.runSync(aggregateVersionRepoNameUtils.makeName(key)),
  );
  for (const suffix of ['one', 'two', 'three']) {
    const command = Effect.runSync(
      prepareSystemServiceCommand(system.services.users.releases[1], {
        contractName: 'saveProfiles',
        payload: { organizationId: key.aggregateId, suffix },
      }),
    );
    expect(
      (
        await api.executeServiceCommand({
          args: [{ command }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  }
  await expect.poll(() => rows(chain, 'selectionAssignments')).toHaveLength(4);
  expect((await chain.executeCommandsThrough(4)).result._tag).toBe('Success');
  const viewer = await authenticateViewer(successor, key.aggregateId);
  const session = await viewer.access.openSession(viewer.sessionRequest);
  const snapshot = {
    args: [{ nodeId: 'node_readiness_viewer' }] as [{ nodeId: string }],
    traceContext: null,
  };
  // Wait for the Actor to enroll at the checkpoint the retained Session will use.
  await expect
    .poll(async () => (await session.getSnapshot(snapshot)).result, {
      timeout: 10_000,
    })
    .toMatchObject({
      _tag: 'Success',
      success: {
        aggregateIndex: 4,
        claims: { identity: { userId: 'fixture-reader' } },
      },
    });

  const { result: checkpoint } = await session.getSnapshot(snapshot);
  assert(
    checkpoint._tag === 'Success',
    checkpoint._tag === 'Failure' ? checkpoint.failure.code : undefined,
  );
  const resume = JSON.stringify({
    type: 'resume',
    nodeId: snapshot.args[0].nodeId,
  });

  const ticketRequest = {
    args: [] as [],
    traceContext: null,
  };
  const upgradeRequest = (ticket: string) =>
    new Request(
      `https://system/ws-aggregate-session-commands?ticket=${ticket}`,
      { headers: { Upgrade: 'websocket' } },
    );
  const decodeFrame = Schema.decodeUnknownSync(
    Schema.fromJsonString(AggregateSocketServerMessageSchema),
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
  retainedSocket.socket.send(
    JSON.stringify({
      type: 'readResourceChanges',
      request: { afterIndex: null },
    }),
  );
  const { page: base } = await vi.waitUntil(
    () => retainedSocket.frames.find(frame => frame.type === 'resourcePage'),
    10000,
  );
  expect(base.checkpoint).toEqual({
    aggregateIndex: checkpoint.success.aggregateIndex,
    dispositionChainHash: checkpoint.success.dispositionChainHash,
  });
  assert(base.checkpoint && base.view);
  const catchUp = JSON.stringify({
    type: 'readResourceChanges',
    request: {
      afterIndex: base.checkpoint.aggregateIndex,
      dispositionChainHash: base.checkpoint.dispositionChainHash,
      view: base.view,
    },
  });
  const readyFrames = retainedSocket.frames.slice();

  // 2 — Hold the next subscription update and check the retained Session.
  await local.holdMaterialization([5]);
  const command = Effect.runSync(
    prepareSystemServiceCommand(system.services.users.releases[1], {
      contractName: 'saveProfiles',
      payload: { organizationId: key.aggregateId, suffix: '-session-refresh' },
    }),
  );
  expect(
    (
      await api.executeServiceCommand({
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
  retainedSocket.socket.send(catchUp);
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
    (await session.createWebSocketTicket({ args: [], traceContext: null }))
      .result,
  ).toMatchObject(unavailable);
  const held = await local.materializationFaultState();
  expect(held.refused).toContain(5);
  expect(
    (await consumer.readEvaluatedCommand({ aggregateIndex: 5 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-committed-result-missing' },
  });
  const fencing = () =>
    runInDurableObject(catalog(), ({ db, schema }, { storage: { kv } }) => ({
      pins: registeredReleaseUses(kv, successor).filter(
        use => use.repoType === 'AggregateVersionRepo',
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
        aggregateIndex: 5,
        claims: { identity: { userId: 'fixture-reader' } },
        resources: expect.arrayContaining([
          expect.objectContaining({
            id: 'pro_alice-session-refresh',
            username: 'Alice',
          }),
          expect.objectContaining({
            id: 'pro_bob-session-refresh',
            username: 'Bob',
          }),
        ]),
      },
    });
  const assignment = (await rows(chain, 'selectionAssignments')).find(
    row => row.destinationIndex === 5,
  );
  assert(assignment);
  expect(
    (await consumer.readEvaluatedCommand({ aggregateIndex: 5 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: assignment.id, aggregateIndex: 5 },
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
  recoveredSocket.socket.send(catchUp);
  const { page } = await vi.waitUntil(
    () => recoveredSocket.frames.find(frame => frame.type === 'resourcePage'),
    10000,
  );
  const { result: freshCheckpoint } = await session.getSnapshot(snapshot);
  assert(
    freshCheckpoint._tag === 'Success',
    freshCheckpoint._tag === 'Failure'
      ? freshCheckpoint.failure.code
      : undefined,
  );
  expect(page.checkpoint).toEqual({
    aggregateIndex: 5,
    dispositionChainHash: freshCheckpoint.success.dispositionChainHash,
  });
  expect(
    page.rows
      .filter(row => !row.deleted)
      .map(row => ({ ...JSON.parse(row.resource), lastIndex: row.lastIndex })),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'pro_alice-session-refresh',
        username: 'Alice',
        lastIndex: 5,
      }),
      expect.objectContaining({
        id: 'pro_bob-session-refresh',
        username: 'Bob',
        lastIndex: 5,
      }),
    ]),
  );
  recoveredSocket.socket.send(
    JSON.stringify({
      type: 'readPushResolutions',
      afterPushIndex: 0,
      through: 5,
    }),
  );
  await expect
    .poll(() => recoveredSocket.frames.at(-1))
    .toEqual({
      type: 'pushResolutions',
      resolutions: [],
      through: 5,
      hasMore: false,
    });
  recoveredSocket.socket.send(
    JSON.stringify({
      type: 'follow',
      checkpoint: page.checkpoint,
      view: page.view,
      outcomeIndex: 0,
    }),
  );
  await expect
    .poll(() => recoveredSocket.frames.at(-1)?.type)
    .toBe('following');
  recoveredSocket.socket.send(
    JSON.stringify({
      type: 'pushAggregateCommand',
      command: {
        ...successor,
        aggregateId: key.aggregateId,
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
        payload: JSON.stringify({ subscription: 'memberProfilePublisher' }),
      },
    }),
  );
  await expect
    .poll(() => recoveredSocket.frames.at(-1))
    .toMatchObject({
      type: 'aggregateCommandAdmissionFailed',
      pushIndex: 1,
      failure: { code: 'aggregate-session-command-contract-unavailable' },
    });
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 6 })).result,
  ).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect((await session.getSnapshot(snapshot)).result).toEqual(freshCheckpoint);
  expect(await fencing()).toEqual({ pins: [], tickets: [] });
}, 30_000);

// 1. Establish the predecessor evaluation through position 79.
// 2. Branch at 79 and apply the next update at 80.
// 3. Refuse the private command and admit authored work at 81.
it('branches Acme through its evaluation at 79 and applies the next Users update at 80', async () => {
  const aggregateId = 'acme';

  // 1 — Establish the predecessor evaluation through position 79.
  await acceptInitialHostedCatalog(
    baseline,
    incumbentPins,
    organization.aggregateName,
    [aggregateId],
  );
  const systemId = getInstanceSystemId();
  const key = { systemId, ...organization, aggregateId };
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  const source = Effect.runSync(
    getServiceChain({ key: { systemId, ...users } }),
  );
  const predecessor = await Effect.runPromise(getAggregateVersionRepo({ key }));

  // The initial snapshot occupies 1. Each later source commit selects two new rows.
  for (let index = 2; index <= 79; index++) {
    expect(
      (
        await source.executeDirectCommand({
          command: {
            ...users,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: JSON.stringify({
              organizationId: aggregateId,
              suffix: String(index),
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  }
  await expect
    .poll(async () => (await rows(chain, 'selectionAssignments')).at(-1), {
      timeout: 20_000,
    })
    .toMatchObject({ sourceIndex: 78, destinationIndex: 79 });
  expect((await chain.executeCommandsThrough(79)).result._tag).toBe('Success');
  expect((await predecessor.catchupCommands(79)).result._tag).toBe('Success');
  const boundary = await predecessor.readEvaluatedCommand({
    aggregateIndex: 79,
  });
  expect(boundary.result).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'applySubscriptionDelta',
      aggregateIndex: 79,
      operations: [{ operationName: 'create' }, { operationName: 'create' }],
    },
  });

  // 2 — Branch at 79 and apply the next update at 80.
  await acceptHostedSuccessor(candidate, pins);
  const branchKey = { ...key, ...successor };
  const branch = await Effect.runPromise(
    getAggregateVersionRepo({ key: branchKey }),
  );
  const history = await Effect.runPromise(
    getAggregateVersionChain({ key: branchKey }),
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
    success: { rows: [{ firstAggregateIndex: 80 }] },
  });
  expect(
    (await history.getEvaluatedCommand({ aggregateIndex: 79 })).result,
  ).toEqual(boundary.result);
  expect(
    (await branch.getRepoTableRows({ tableName: 'branchImport' })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ acknowledged: true, caughtUpThrough: 79 }] },
  });
  expect(
    (await branch.readEvaluatedCommand({ aggregateIndex: 79 })).result,
  ).toEqual(boundary.result);
  const inherited = await rows(branch, 'profile');
  expect(inherited).toHaveLength(156);
  const byId = (a: { id?: unknown }, b: { id?: unknown }) =>
    String(a.id).localeCompare(String(b.id));
  expect(inherited.toSorted(byId)).toEqual(
    (await rows(predecessor, 'profile')).toSorted(byId),
  );
  expect(inherited).toContainEqual(
    expect.objectContaining({ id: 'pro_alice79' }),
  );
  expect(
    (await branch.readEvaluatedCommand({ aggregateIndex: 80 })).result,
  ).toMatchObject({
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
          payload: '{"organizationId":"acme","suffix":"80"}',
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  await expect
    .poll(async () => (await rows(chain, 'selectionAssignments')).at(-1))
    .toMatchObject({ sourceIndex: 79, destinationIndex: 80 });
  expect((await chain.executeCommandsThrough(80)).result._tag).toBe('Success');
  expect((await branch.catchupCommands(80)).result._tag).toBe('Success');
  expect(
    (await branch.readEvaluatedCommand({ aggregateIndex: 80 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'applySubscriptionDelta',
      aggregateIndex: 80,
      operations: [{ operationName: 'create' }, { operationName: 'create' }],
    },
  });
  expect(await rows(branch, 'profile')).toContainEqual(
    expect.objectContaining({ id: 'pro_alice80' }),
  );
  expect(await rows(branch, 'profile')).toHaveLength(158);
  expect(
    (await branch.readEvaluatedCommand({ aggregateIndex: 79 })).result,
  ).toEqual(boundary.result);

  // 3 — Refuse the private command and admit authored work at 81.
  const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
  assert(zerospinSecretKey);
  const gateway = new GatewayApi(
    Layer.succeed(GatewayRequest, { signal: undefined }),
  );
  const api = await gateway.getSystemApi({ zerospinSecretKey });
  const named = await gateway.getAggregateApi({
    ...successor,
    aggregateId,
    zerospinSecretKey,
  });
  const before = await named.profiles!('all');
  expect(before).toMatchObject({
    _tag: 'Success',
    success: expect.arrayContaining([
      expect.objectContaining({ id: 'pro_alice79' }),
    ]),
  });
  expect(
    (
      await api.executeSystemAggregateCommand({
        args: [
          {
            command: {
              ...successor,
              aggregateId,
              origin: 'direct',
              commandName: 'endSubscription',
              contractVersion: 1,
              payload: JSON.stringify({
                subscription: 'memberProfilePublisher',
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
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 81 })).result,
  ).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect(await named.profiles!('all')).toEqual(before);
  const authored = Effect.runSync(
    prepareSystemAggregateCommand(system.aggregates.organization.releases[2], {
      aggregateId,
      contractName: 'addTeamMember',
      payload: { userId: 'after-refusal' },
    }),
  );
  expect(
    (
      await api.executeSystemAggregateCommand({
        args: [{ command: authored }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 81 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      origin: 'direct',
      commandName: 'addTeamMember',
      aggregateVersion: 2,
    },
  });
}, 60_000);

/*
 * 1. Establish the serving Organization and its original Users binding.
 * 2. Hold acknowledgement of End and exercise the fenced Acme calls.
 * 3. Retry initialization and verify the replacement stream resumes propagation.
 */
retirementTest.each([
  {
    schedule: 'later Users work',
    publishAfterStop: true,
    nextSourceIndex: 2,
    profileIds: [
      'pro_aliceafter-stop',
      'pro_alicebefore-stop',
      'pro_bobafter-stop',
      'pro_bobbefore-stop',
    ],
  },
  {
    schedule: 'unchanged Users source position',
    publishAfterStop: false,
    nextSourceIndex: 1,
    profileIds: ['pro_alicebefore-stop', 'pro_bobbefore-stop'],
  },
])(
  'fences Acme during a frozen Users stop and restores its profiles through one fresh start ($schedule)',
  async ({ publishAfterStop, nextSourceIndex, profileIds }) => {
    // 1 — Establish the serving Organization and its original Users binding.
    await manualCatalogAlarm();
    const aggregateId = 'acme';
    const systemId = getInstanceSystemId();
    await acceptInitialHostedCatalog(
      baseline,
      incumbentPins,
      organization.aggregateName,
      [aggregateId],
    );
    const incumbentAddress = { ...organization, aggregateId };
    const successorAddress = { ...successor, aggregateId };
    const sourceKey = { systemId, ...users };
    const chain = Effect.runSync(
      AggregateChain.getRepo({ key: { systemId, ...incumbentAddress } }),
    );
    const source = Effect.runSync(getServiceChain({ key: sourceKey }));
    const publisher = await Effect.runPromise(
      getServiceVersionRepo({ key: sourceKey }),
    );
    const publisherStub = env.HOSTED_SELECTION_USERS_PUBLISHER.getByName(
      Effect.runSync(serviceVersionRepoNameUtils.makeName(sourceKey)),
    );
    const assignments = () => rows(chain, 'selectionAssignments');
    const streams = () => rows(publisher, 'subscriptions');
    const progress = () =>
      runInDurableObject(chain, ({ db, schema }) =>
        db.select().from(schema.commandProgress).get(),
      );
    const retired = () =>
      runInDurableObject(catalog(), (_, { storage: { kv } }) =>
        isReleaseRetired(kv, organization),
      );
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
    assert(zerospinSecretKey);
    const api = await gateway.getSystemApi({ zerospinSecretKey });
    const incumbent = await gateway.getAggregateApi({
      ...incumbentAddress,
      zerospinSecretKey,
    });

    await expectHostedRetirementRefusal(
      baseline,
      incumbentPins,
      [users],
      1,
      'Aggregate organization@1 requires Service users@1 (subscription)',
    );
    const initialProfiles = Effect.runSync(
      prepareSystemServiceCommand(system.services.users.releases[1], {
        contractName: 'saveProfiles',
        payload: { organizationId: aggregateId, suffix: 'before-stop' },
      }),
    );
    expect(
      (
        await api.executeServiceCommand({
          args: [{ command: initialProfiles }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
    await expect.poll(assignments).toMatchObject([
      {
        inputTag: 'Initial',
        sourceIndex: 0,
        destinationIndex: 1,
        predecessorCommandId: null,
      },
      { inputTag: 'Delta', sourceIndex: 1, destinationIndex: 2 },
    ]);
    const [start, delta] = await assignments();
    assert(start && delta);
    expect(await rows(publisher, 'profile')).toContainEqual(
      expect.objectContaining({
        id: 'pro_alicebefore-stop',
        organizationId: aggregateId,
      }),
    );
    const deliveredDelta = await chain.getAggregateCommand({
      aggregateIndex: Number(delta.destinationIndex),
    });
    expect(deliveredDelta.result).toMatchObject({
      _tag: 'Success',
      success: {
        origin: 'subscription',
        commandName: 'applySubscriptionDelta',
        contractVersion: 1,
        publisherName: 'users',
        publisherVersion: 1,
        sourceIndex: 1,
        payload: {
          subscription: 'memberProfilePublisher',
          previousSourceIndex: 0,
          upserted: [
            expect.objectContaining({
              id: 'pro_alicebefore-stop',
              username: 'Alice',
            }),
            expect.objectContaining({
              id: 'pro_bobbefore-stop',
              username: 'Bob',
            }),
          ],
        },
      },
    });
    expect(JSON.stringify(deliveredDelta.result)).not.toContain(
      'organizationId',
    );
    await expect.poll(streams).toMatchObject([
      {
        enrolledAt: 0,
        acknowledgedIndex: 1,
        startCommandId: start.id,
        endCommandId: null,
      },
    ]);
    const incumbentRepo = await Effect.runPromise(
      getAggregateVersionRepo({ key: { systemId, ...incumbentAddress } }),
    );
    expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
    expect((await incumbentRepo.catchupCommands(2)).result._tag).toBe(
      'Success',
    );
    expect(await incumbent.profiles!('all')).toMatchObject({
      _tag: 'Success',
      success: [{ id: 'pro_alicebefore-stop' }, { id: 'pro_bobbefore-stop' }],
    });

    const authorized = Effect.runSync(
      prepareSystemAggregateCommand(
        system.aggregates.organization.releases[1],
        {
          aggregateId,
          contractName: 'addTeamMember',
          payload: { userId: 'before-fence' },
        },
      ),
    );
    expect(
      (
        await api.executeSystemAggregateCommand({
          args: [{ command: authorized }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });

    // 2 — Hold acknowledgement of End and exercise the fenced Acme calls.
    const originalAdmit = AggregateChain.prototype.admitServiceSelection;
    const keepReceiverWork = await runInDurableObject(
      chain,
      (_, state) => (work: Promise<unknown>) => state.waitUntil(work),
    );
    const originalCanAdmit = Promise.withResolvers<void>();
    type IEndReply = Awaited<ReturnType<typeof originalAdmit>>['result'];
    let originalResult: IEndReply | undefined;
    let droppedResult: IEndReply | undefined;
    let recoveredResult: IEndReply | undefined;
    let endCalls = 0;
    let admitRetry = false;
    let acknowledgeEnd = false;
    const admit = vi
      .spyOn(AggregateChain.prototype, 'admitServiceSelection')
      .mockImplementation(async function (this: AggregateChain, delivery) {
        if (
          delivery.binding.aggregateId !== aggregateId ||
          delivery.inputs[0]?._tag !== 'End'
        ) {
          return originalAdmit.call(this, delivery);
        }
        endCalls += 1;
        if (endCalls === 1) {
          // The call reached AggregateChain, but the caller lost its transport.
          // Preserve that same received request before admission until after recovery.
          keepReceiverWork(
            originalCanAdmit.promise.then(async () => {
              originalResult = (await originalAdmit.call(this, delivery))
                .result;
            }),
          );
          throw new Error('interrupt original End transport before admission');
        }
        if (!admitRetry) throw new Error('hold End before admission');
        const reply = await originalAdmit.call(this, delivery);
        if (!acknowledgeEnd) {
          droppedResult = reply.result;
          throw new Error('drop committed End reply');
        }
        recoveredResult = reply.result;
        return reply;
      });
    try {
      await activateHostedRetirement(
        baseline,
        incumbentPins,
        [organization],
        1,
      );
      expect(
        (await catalog().retireReleases([organization])).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { status: 'retiring', releases: [organization] },
      });
      await expect.poll(() => endCalls).toBeGreaterThan(0);
      expect(await assignments()).toEqual([start, delta]);
      expect(await streams()).toMatchObject([
        {
          stopSourceIndex: 1,
          stopSelectedThrough: 1,
          startCommandId: start.id,
          endCommandId: null,
        },
      ]);
      expect(await retired()).toBe(false);

      const beforeRefusal = await progress();
      await expect(incumbent.profiles!('all')).rejects.toMatchObject({
        code: 'owner-release-retired',
      });
      const refused = Effect.runSync(
        prepareSystemAggregateCommand(
          system.aggregates.organization.releases[1],
          {
            aggregateId,
            contractName: 'addTeamMember',
            payload: { userId: 'after-fence' },
          },
        ),
      );
      expect(
        (
          await api.executeSystemAggregateCommand({
            args: [{ command: refused }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
      expect(await progress()).toEqual(beforeRefusal);
      await expectHostedRetirementRefusal(
        baseline,
        incumbentPins,
        [organization, users],
        2,
        'overlap an existing retirement group',
      );

      const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
      expect(
        await deploy({
          action: 'begin',
          ...attempt,
          spec: makeRetirementSpec(candidate, [organization]),
          modules: pins.map(({ release, buildSha256 }) => ({
            release,
            buildSha256,
          })),
          expectedServingOrder: 2,
          expectedCatalogOrder: 2,
        }),
      ).toMatchObject({ status: 'ready' });
      const commit = { action: 'commit', ...attempt, pins };
      const beforeEnd = await deploy(commit).then(
        value => ({ value }),
        (error: unknown) => ({ error }),
      );
      expect(beforeEnd).toMatchObject({
        error: { code: 'selection-enrollment-stop-pending' },
      });
      await expect
        .poll(() => deploy({ action: 'read' }))
        .toMatchObject({ servingOrder: 2, catalogOrder: 3 });
      await expect(
        gateway.getAggregateApi({ ...successorAddress, zerospinSecretKey }),
      ).rejects.toThrow('owner-release-not-ready');
      expect(await streams()).toHaveLength(1);
      expect(await assignments()).toEqual([start, delta]);

      if (publishAfterStop) {
        expect(
          (
            await source.executeDirectCommand({
              command: {
                ...users,
                origin: 'direct',
                commandName: 'saveProfiles',
                contractVersion: 1,
                payload: '{"organizationId":"acme","suffix":"after-stop"}',
              },
            })
          ).result,
        ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      }
      expect(await streams()).toMatchObject([
        { stopSourceIndex: 1, stopSelectedThrough: 1 },
      ]);

      await evictDurableObject(publisherStub);
      admitRetry = true;
      await expect
        .poll(() => droppedResult, { timeout: 10_000 })
        .toMatchObject({ _tag: 'Success' });
      const end = (await assignments()).at(-1);
      assert(end);
      expect(end).toMatchObject({
        inputTag: 'End',
        sourceIndex: 1,
        destinationIndex: 4,
        predecessorCommandId: start.id,
      });
      expect(await streams()).toMatchObject([{ endCommandId: null }]);
      expect(await retired()).toBe(false);
      expect(
        (await catalog().retireReleases([organization])).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { status: 'retiring', releases: [organization] },
      });

      await evictDurableObject(publisherStub);
      acknowledgeEnd = true;
      // Only the publisher alarm can send the End retry while this test just
      // observes AggregateChain. Inspect the publisher's acknowledgement next.
      await expect
        .poll(() => recoveredResult, { timeout: 10_000 })
        .toEqual(droppedResult);
      await expect.poll(streams, { timeout: 10_000 }).toMatchObject([
        {
          aggregateVersion: 1,
          stopSourceIndex: 1,
          stopSelectedThrough: 1,
          startCommandId: start.id,
          endCommandId: end.id,
        },
      ]);
      expect(await assignments()).toEqual([start, delta, end]);
      await evictDurableObject(catalog());
      await manualCatalogAlarm();
      expect(await runDurableObjectAlarm(catalog())).toBe(true);
      await expect.poll(retired, { timeout: 10_000 }).toBe(true);
      await expect
        .poll(
          async () => {
            try {
              return await deploy(commit);
            } catch {
              return undefined;
            }
          },
          { timeout: 10_000 },
        )
        .toMatchObject({ outcome: 'activated', servingOrder: 3 });

      // 3 — Retry initialization and verify the replacement stream resumes propagation.
      const next = (await assignments()).at(-1);
      assert(next);
      expect(next).toMatchObject({
        inputTag: 'Initial',
        sourceIndex: nextSourceIndex,
        destinationIndex: 5,
        predecessorCommandId: end.id,
      });
      expect(new Set([start.id, end.id, next.id]).size).toBe(3);
      const deliveredInitial = await chain.getAggregateCommand({
        aggregateIndex: Number(next.destinationIndex),
      });
      expect(deliveredInitial.result).toMatchObject({
        _tag: 'Success',
        success: {
          id: next.id,
          commandName: 'startSubscription',
          payload: {
            rows: expect.arrayContaining(
              profileIds.map(id => expect.objectContaining({ id })),
            ),
          },
        },
      });
      expect(JSON.stringify(deliveredInitial.result)).not.toContain(
        'organizationId',
      );
      expect(await assignments()).toEqual([start, delta, end, next]);
      expect(
        (await streams()).filter(stream => stream.endCommandId === null),
      ).toMatchObject([
        {
          aggregateVersion: 2,
          enrolledAt: nextSourceIndex,
          acknowledgedIndex: nextSourceIndex,
          previousEndCommandId: end.id,
          startCommandId: next.id,
          stopSourceIndex: null,
        },
      ]);
      const current = await gateway.getAggregateApi({
        ...successorAddress,
        zerospinSecretKey,
      });
      const recoveredProfiles = await current.profiles!('all');
      expect(recoveredProfiles).toMatchObject({
        _tag: 'Success',
        success: profileIds.map(id => ({ id })),
      });
      expect(JSON.stringify(recoveredProfiles)).not.toContain('organizationId');
      const successorRepo = await Effect.runPromise(
        getAggregateVersionRepo({ key: { systemId, ...successorAddress } }),
      );
      expect(
        (await successorRepo.readEvaluatedCommand({ aggregateIndex: 4 }))
          .result,
      ).toMatchObject({
        _tag: 'Success',
        success: {
          id: end.id,
          operations: [
            { operationName: 'delete' },
            { operationName: 'delete' },
          ],
        },
      });
      expect(
        (await successorRepo.readEvaluatedCommand({ aggregateIndex: 5 }))
          .result,
      ).toMatchObject({
        _tag: 'Success',
        success: {
          id: next.id,
          operations: profileIds.map(() => ({
            operationName: 'create',
          })),
        },
      });

      originalCanAdmit.resolve();
      await expect.poll(() => originalResult).toEqual(droppedResult);
      expect(await assignments()).toEqual([start, delta, end, next]);
      await expect(incumbent.profiles!('all')).rejects.toMatchObject({
        code: 'owner-release-retired',
      });
      expect(
        (
          await source.executeDirectCommand({
            command: {
              ...users,
              origin: 'direct',
              commandName: 'saveProfiles',
              contractVersion: 1,
              payload: '{"organizationId":"acme","suffix":"after-delayed-end"}',
            },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      await expect.poll(assignments).toMatchObject([
        start,
        delta,
        end,
        next,
        {
          inputTag: 'Delta',
          sourceIndex: nextSourceIndex + 1,
          destinationIndex: 6,
          aggregateVersion: 2,
        },
      ]);
      expect((await chain.executeCommandsThrough(6)).result._tag).toBe(
        'Success',
      );
      expect((await successorRepo.catchupCommands(6)).result._tag).toBe(
        'Success',
      );
      expect(await current.profiles!('all')).toMatchObject({
        _tag: 'Success',
        success: expect.arrayContaining([
          expect.objectContaining({
            id: 'pro_aliceafter-delayed-end',
            username: 'Alice',
          }),
          expect.objectContaining({
            id: 'pro_bobafter-delayed-end',
            username: 'Bob',
          }),
        ]),
      });
      const after = Effect.runSync(
        prepareSystemAggregateCommand(
          system.aggregates.organization.releases[2],
          {
            aggregateId,
            contractName: 'addTeamMember',
            payload: { userId: 'after-recovery' },
          },
        ),
      );
      expect(
        (
          await api.executeSystemAggregateCommand({
            args: [{ command: after }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    } finally {
      originalCanAdmit.resolve();
      admit.mockRestore();
    }
  },
  30_000,
);

/*
 * 1. Establish the original stream shared by both Organization releases.
 * 2. Retire the original evaluator and apply another update through the successor.
 * 3. Retire the final evaluator and verify the stream ends.
 */
retirementTest(
  'continues the original Users stream after Organization@1 retires and ends it after Organization@2 retires',
  async () => {
    // 1 — Establish the original stream shared by both Organization releases.
    const aggregateId = 'acme';
    const systemId = getInstanceSystemId();
    await acceptInitialHostedCatalog(
      baseline,
      incumbentPins,
      organization.aggregateName,
      [aggregateId],
    );
    await acceptHostedSuccessor(candidate, pins);
    const key = { systemId, ...successor, aggregateId };
    const chain = Effect.runSync(AggregateChain.getRepo({ key }));
    const source = Effect.runSync(
      getServiceChain({ key: { systemId, ...users } }),
    );
    const publisher = await Effect.runPromise(
      getServiceVersionRepo({ key: { systemId, ...users } }),
    );
    const consumer = await Effect.runPromise(getAggregateVersionRepo({ key }));
    const [start] = await rows(chain, 'selectionAssignments');
    assert(start);
    expect(start).toMatchObject({
      inputTag: 'Initial',
      aggregateVersion: 1,
      destinationIndex: 1,
    });

    // 2 — Retire the original evaluator and apply another update through the successor.
    await activateHostedRetirement(candidate, pins, [organization], 2);
    await expectHostedRetirementComplete([organization]);
    expect(await rows(publisher, 'subscriptions')).toMatchObject([
      {
        aggregateVersion: 1,
        startCommandId: start.id,
        stopSourceIndex: null,
        endCommandId: null,
      },
    ]);
    expect(
      (
        await source.executeDirectCommand({
          command: {
            ...users,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: '{"organizationId":"acme","suffix":"with-live-sibling"}',
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    await expect
      .poll(() => rows(chain, 'selectionAssignments'))
      .toMatchObject([
        start,
        {
          inputTag: 'Delta',
          aggregateVersion: 1,
          sourceIndex: 1,
          destinationIndex: 2,
        },
      ]);
    const [, delta] = await rows(chain, 'selectionAssignments');
    assert(delta);
    expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
    expect((await consumer.catchupCommands(2)).result._tag).toBe('Success');
    expect(
      (await consumer.readEvaluatedCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { id: delta.id, outcome: { _tag: 'Success' } },
    });
    expect(await rows(consumer, 'profile')).toHaveLength(2);

    // 3 — Retire the final evaluator and verify the stream ends.
    await activateHostedRetirement(
      candidate,
      pins,
      [organization, successor],
      3,
    );
    await expectHostedRetirementComplete([successor]);
    const final = await rows(chain, 'selectionAssignments');
    expect(final).toMatchObject([
      start,
      delta,
      {
        inputTag: 'End',
        aggregateVersion: 1,
        sourceIndex: 1,
        destinationIndex: 3,
        predecessorCommandId: start.id,
      },
    ]);
    expect(await rows(publisher, 'subscriptions')).toMatchObject([
      {
        stopSourceIndex: 1,
        stopSelectedThrough: 1,
        startCommandId: start.id,
        endCommandId: final[2]!.id,
      },
    ]);
  },
  20_000,
);

/*
 * 1. Install the receiver barriers for the Start and End deliveries.
 * 2. Recover the original Start under its retained assignment.
 * 3. Complete End recovery and verify the new Start at the unchanged position.
 */
retirementTest(
  'recovers timed-out hosted Start and End requests at an unchanged Users position',
  async () => {
    // 1 — Install the receiver barriers for the Start and End deliveries.
    await manualCatalogAlarm();
    const aggregateId = 'acme';
    const systemId = getInstanceSystemId();
    const key = { systemId, ...organization, aggregateId };
    const sourceKey = { systemId, ...users };
    const chain = Effect.runSync(AggregateChain.getRepo({ key }));
    const publisherName = Effect.runSync(
      serviceVersionRepoNameUtils.makeName(sourceKey),
    );
    const publisherStub =
      env.HOSTED_SELECTION_USERS_PUBLISHER.getByName(publisherName);
    const keepReceiverWork = await runInDurableObject(
      chain,
      (_, state) => (work: Promise<unknown>) => state.waitUntil(work),
    );
    const admit = AggregateChain.prototype.admitServiceSelection;
    type IResult = Awaited<ReturnType<typeof admit>>['result'];
    const startGate = Promise.withResolvers<void>();
    const endGate = Promise.withResolvers<void>();
    const loseStartReply = Promise.withResolvers<void>();
    const attempts = { Initial: 0, End: 0 };
    const late: Partial<Record<'Initial' | 'End', IResult>> = {};
    let droppedStart: IResult | undefined;
    let recoveredStart: IResult | undefined;
    let recoveredEnd: IResult | undefined;
    vi.spyOn(
      AggregateChain.prototype,
      'admitServiceSelection',
    ).mockImplementation(async function (this: AggregateChain, delivery) {
      const input = delivery.inputs[0];
      if (
        delivery.binding.aggregateId !== aggregateId ||
        delivery.binding.aggregateVersion !== 1 ||
        !input ||
        input._tag === 'Delta'
      ) {
        return admit.call(this, delivery);
      }

      const tag = input._tag;
      attempts[tag]++;
      if (attempts[tag] === 1) {
        // Keep the actual RPC unanswered. Its receiver must survive cancellation
        // so the same delivery can arrive after the successor has started.
        const gate = tag === 'Initial' ? startGate : endGate;
        const work = gate.promise.then(async () => {
          const reply = await admit.call(this, delivery);
          late[tag] = reply.result;
          return reply;
        });
        keepReceiverWork(work);
        return await work;
      }
      const reply = await admit.call(this, delivery);
      if (tag === 'Initial' && attempts.Initial === 2) {
        droppedStart = reply.result;
        await loseStartReply.promise;
        throw new Error('drop committed hosted Start reply');
      }
      if (tag === 'Initial') recoveredStart = reply.result;
      else recoveredEnd = reply.result;
      return reply;
    });
    const assignments = () => rows(chain, 'selectionAssignments');
    try {
      // 2 — Recover the original Start under its retained assignment.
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
            aggregateName: organization.aggregateName,
            aggregateId,
          })
        ).result._tag,
      ).toBe('Success');
      const commit = { action: 'commit', ...initial, pins: incumbentPins };
      await env.SELECTION_CLOCK.holdDeadline();
      const boot = deploy(commit).then(
        value => ({ value }),
        (error: unknown) => ({ error }),
      );
      await expect.poll(() => attempts.Initial, { timeout: 10_000 }).toBe(1);
      const publisher = await Effect.runPromise(
        getServiceVersionRepo({ key: sourceKey }),
      );
      expect(await assignments()).toEqual([]);
      await expect
        .poll(() => env.SELECTION_CLOCK.alarmFired(publisherName), {
          timeout: 10_000,
        })
        .toBe(true);
      expect(attempts.Initial).toBe(1);
      await env.SELECTION_CLOCK.expireDeadline();
      await expect
        .poll(() => droppedStart, { timeout: 10_000 })
        .toMatchObject({ _tag: 'Success' });
      expect(late.Initial).toBeUndefined();
      const [start] = await assignments();
      assert(start);
      expect(start).toMatchObject({
        inputTag: 'Initial',
        sourceIndex: 0,
        destinationIndex: 1,
        predecessorCommandId: null,
      });
      expect(await rows(publisher, 'subscriptions')).toMatchObject([
        { startCommandId: null, acknowledgedIndex: null },
      ]);

      loseStartReply.resolve();
      await expect
        .poll(() => recoveredStart, { timeout: 12_000 })
        .toEqual(droppedStart);
      await expect
        .poll(() => rows(publisher, 'subscriptions'))
        .toMatchObject([{ startCommandId: start.id, acknowledgedIndex: 0 }]);
      await boot;
      await expect
        .poll(
          async () => {
            try {
              return await deploy(commit);
            } catch {
              return undefined;
            }
          },
          { timeout: 10_000 },
        )
        .toMatchObject({ outcome: 'activated', servingOrder: 1 });

      // 3 — Complete End recovery and verify the new Start at the unchanged position.
      await env.SELECTION_CLOCK.holdDeadline();
      await activateHostedRetirement(
        baseline,
        incumbentPins,
        [organization],
        1,
      );
      expect(
        (await catalog().retireReleases([organization])).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { status: 'retiring', releases: [organization] },
      });
      await expect.poll(() => attempts.End, { timeout: 10_000 }).toBe(1);
      expect(await assignments()).toEqual([start]);
      expect(await rows(publisher, 'subscriptions')).toMatchObject([
        { stopSourceIndex: 0, endCommandId: null },
      ]);
      await expect
        .poll(() => env.SELECTION_CLOCK.alarmFired(publisherName), {
          timeout: 10_000,
        })
        .toBe(true);
      expect(attempts.End).toBe(1);
      await env.SELECTION_CLOCK.expireDeadline();
      await expect
        .poll(() => recoveredEnd, { timeout: 10_000 })
        .toMatchObject({ _tag: 'Success' });
      expect(late.End).toBeUndefined();
      const [, end] = await assignments();
      assert(end);
      expect(end).toMatchObject({
        inputTag: 'End',
        sourceIndex: 0,
        destinationIndex: 2,
        predecessorCommandId: start.id,
      });
      await expect
        .poll(() => rows(publisher, 'subscriptions'))
        .toMatchObject([{ endCommandId: end.id }]);

      await evictDurableObject(catalog());
      await manualCatalogAlarm();
      expect(await runDurableObjectAlarm(catalog())).toBe(true);
      await expect
        .poll(() =>
          runInDurableObject(catalog(), (_, { storage: { kv } }) =>
            isReleaseRetired(kv, organization),
          ),
        )
        .toBe(true);
      await acceptHostedSuccessor(
        makeRetirementSpec(candidate, [organization]),
        pins,
        2,
      );
      const [, , next] = await assignments();
      assert(next);
      expect(next).toMatchObject({
        inputTag: 'Initial',
        sourceIndex: 0,
        destinationIndex: 3,
        predecessorCommandId: end.id,
        aggregateVersion: 2,
      });
      expect(new Set([start.id, end.id, next.id]).size).toBe(3);

      startGate.resolve();
      endGate.resolve();
      await expect
        .poll(() => late)
        .toEqual({ Initial: droppedStart, End: recoveredEnd });
      expect(await assignments()).toEqual([start, end, next]);
      expect(
        (await rows(publisher, 'subscriptions')).filter(
          row => row.endCommandId === null,
        ),
      ).toMatchObject([
        {
          startCommandId: next.id,
          previousEndCommandId: end.id,
          acknowledgedIndex: 0,
        },
      ]);

      // Workerd eviction waits for outstanding transport, even after the sender
      // has timed out. Both late replies have now left AggregateChain.
      await evictDurableObject(publisherStub);
      const source = Effect.runSync(getServiceChain({ key: sourceKey }));
      expect(
        (
          await source.executeDirectCommand({
            command: {
              ...users,
              origin: 'direct',
              commandName: 'saveProfiles',
              contractVersion: 1,
              payload: '{"organizationId":"acme","suffix":"after-timeout"}',
            },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      await expect.poll(assignments).toMatchObject([
        start,
        end,
        next,
        {
          inputTag: 'Delta',
          sourceIndex: 1,
          destinationIndex: 4,
          aggregateVersion: 2,
        },
      ]);
      const consumer = await Effect.runPromise(
        getAggregateVersionRepo({ key: { ...key, ...successor } }),
      );
      expect((await chain.executeCommandsThrough(4)).result._tag).toBe(
        'Success',
      );
      expect((await consumer.catchupCommands(4)).result._tag).toBe('Success');
      expect(await consumer.readReleaseApi('profiles', 'all')).toMatchObject({
        _tag: 'Success',
        success: [
          { id: 'pro_aliceafter-timeout' },
          { id: 'pro_bobafter-timeout' },
        ],
      });
    } finally {
      startGate.resolve();
      endGate.resolve();
      loseStartReply.resolve();
      await env.SELECTION_CLOCK.resetDeadline();
    }
  },
  45_000,
);

/*
 * 1. Prepare Beacon first use on a binding shared with the incumbent.
 * 2. Interrupt the captured first use and retire its earliest evaluator.
 * 3. Retry with the successor and then apply the later subscription update.
 */
retirementTest(
  'preserves the Beacon first-use bound when its earliest sharing evaluator retires',
  async () => {
    // 1 — Prepare Beacon first use on a binding shared with the incumbent.
    await manualCatalogAlarm();
    await acceptInitialHostedCatalog(
      baseline,
      incumbentPins,
      organization.aggregateName,
      [],
    );
    await acceptHostedSuccessor(candidate, pins);
    const aggregateId = 'beacon';
    const systemId = getInstanceSystemId();
    const address = { ...successor, aggregateId };
    const key = { systemId, ...address };
    const chain = Effect.runSync(AggregateChain.getRepo({ key }));
    const source = Effect.runSync(
      getServiceChain({ key: { systemId, ...users } }),
    );
    const publisher = await Effect.runPromise(
      getServiceVersionRepo({ key: { systemId, ...users } }),
    );
    const consumer = await Effect.runPromise(getAggregateVersionRepo({ key }));
    const local = env.HOSTED_SELECTION_CONSUMER.getByName(
      Effect.runSync(aggregateVersionRepoNameUtils.makeName(key)),
    );
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
    assert(zerospinSecretKey);
    const api = await gateway.getSystemApi({ zerospinSecretKey });
    const read = prepareReadQuery(
      makeQueryDbVersion(system.aggregates.organization.releases[2]).findMany(
        profile,
        { orderBy: { id: 'asc' } },
      ),
    );
    const request: Parameters<typeof api.executeAggregateQuery>[0] = {
      args: [{ ...address, ...read.request }],
      traceContext: null,
    };
    const grant = () =>
      runInDurableObject(catalog(), (_, { storage: { kv } }) =>
        kv.get(selectionReadinessKey(successor, aggregateId)),
      );

    expect(
      (
        await source.executeDirectCommand({
          command: {
            ...users,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: '{"organizationId":"beacon","suffix":"original-bound"}',
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    const bindingName = getOwnerReleaseBindingName(users);
    const owner = env[bindingName];
    assert(owner);
    const captures: { version: number; id: string; through: number }[] = [];
    Reflect.set(
      env,
      bindingName,
      new Proxy(owner, {
        get(binding, method) {
          if (method === 'catchupServiceSelection') {
            const catchup: typeof owner.catchupServiceSelection = async (
              source,
              input,
              lifetime,
            ) => {
              const reply = await binding.catchupServiceSelection(
                source,
                input,
                lifetime,
              );
              if (
                input.binding.aggregateId === aggregateId &&
                input.initializationId &&
                reply.result._tag === 'Success'
              ) {
                captures.push({
                  version: input.binding.aggregateVersion,
                  id: input.initializationId,
                  through: reply.result.success,
                });
                if (captures.length === 1) {
                  throw new Error('drop Beacon publisher readiness reply');
                }
              }
              return reply;
            };
            return catchup;
          }
          return forwardOwnerMethod(binding, method);
        },
      }),
    );
    try {
      // 2 — Interrupt the captured first use and retire its earliest evaluator.
      expect((await api.executeAggregateQuery(request)).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'zerospin-deployment-system-repo-unavailable' },
      });
      expect(captures).toEqual([
        { version: 1, id: expect.any(String), through: 1 },
      ]);
      expect(await grant()).toBeUndefined();
      const [initial] = await rows(chain, 'selectionAssignments');
      assert(initial);
      expect(initial).toMatchObject({
        inputTag: 'Initial',
        aggregateVersion: 1,
        sourceIndex: 1,
        destinationIndex: 1,
      });

      const { attempt, retirement } = await activateHostedRetirement(
        candidate,
        pins,
        [organization],
        2,
      );
      await expectHostedRetirementComplete([organization]);
      expect(captures).toEqual([
        captures[0],
        {
          version: 2,
          id: ownerInitializationId({
            hash: retirement.hash,
            hosted: { ...attempt, catalogOrder: 3, owners: null },
          }),
          through: 1,
        },
      ]);
      expect(await rows(chain, 'selectionAssignments')).toEqual([initial]);
      expect(await rows(publisher, 'subscriptions')).toMatchObject([
        {
          aggregateId,
          aggregateVersion: 1,
          startCommandId: initial.id,
          stopSourceIndex: null,
          endCommandId: null,
        },
      ]);

      await local.holdMaterialization([2]);
      expect(
        (
          await source.executeDirectCommand({
            command: {
              ...users,
              origin: 'direct',
              commandName: 'saveProfiles',
              contractVersion: 1,
              payload: '{"organizationId":"beacon","suffix":"later-bound"}',
            },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
      await expect
        .poll(() => rows(chain, 'selectionAssignments'))
        .toMatchObject([
          initial,
          {
            inputTag: 'Delta',
            aggregateVersion: 1,
            sourceIndex: 2,
            destinationIndex: 2,
          },
        ]);
      const [, later] = await rows(chain, 'selectionAssignments');
      assert(later);
      expect((await chain.executeCommandsThrough(2)).result._tag).toBe(
        'Success',
      );

      // 3 — Retry with the successor and then apply the later subscription update.
      const retried = (await api.executeAggregateQuery(request)).result;
      // The successor applied the deployment's captured bound before the later write.
      expect(captures).toHaveLength(2);
      assert(retried._tag === 'Success');
      expect(read.mapRows(retried.success.rows)).toMatchObject([
        { id: 'pro_aliceoriginal-bound', username: 'Alice' },
        { id: 'pro_boboriginal-bound', username: 'Bob' },
      ]);
      expect(await grant()).toBe('ready');
      expect(
        (await consumer.readEvaluatedCommand({ aggregateIndex: 1 })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { id: initial.id, outcome: { _tag: 'Success' } },
      });
      expect(
        (await consumer.readEvaluatedCommand({ aggregateIndex: 2 })).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'aggregate-committed-result-missing' },
      });
      expect(await rows(chain, 'selectionAssignments')).toEqual([
        initial,
        later,
      ]);

      await local.holdMaterialization([]);
      expect((await consumer.catchupCommands(2)).result._tag).toBe('Success');
      expect(
        (await consumer.readEvaluatedCommand({ aggregateIndex: 2 })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { id: later.id, outcome: { _tag: 'Success' } },
      });
      const after = (await api.executeAggregateQuery(request)).result;
      assert(after._tag === 'Success');
      expect(read.mapRows(after.success.rows)).toMatchObject([
        { id: 'pro_alicelater-bound' },
        { id: 'pro_aliceoriginal-bound' },
        { id: 'pro_boblater-bound' },
        { id: 'pro_boboriginal-bound' },
      ]);
    } finally {
      Reflect.set(env, bindingName, owner);
    }
  },
  20_000,
);

/*
 * 1. Hold Acme's real enrollment reply before SystemRepo checkpoints it.
 * 2. Enter public initialization while the hosted commit waits.
 * 3. Complete both callers with one enrollment.
 */
it('joins public initialization to the hosted owner startup for Acme', async () => {
  await manualCatalogAlarm();
  await acceptInitialHostedCatalog(
    baseline,
    incumbentPins,
    organization.aggregateName,
    ['acme'],
  );
  const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
  assert(zerospinSecretKey);
  const api = await new GatewayApi(
    Layer.succeed(GatewayRequest, { signal: undefined }),
  ).getSystemApi({ zerospinSecretKey });

  // 1 — Count invocations before the real reply can be interrupted.
  const hold = Promise.withResolvers<void>();
  let enrollments = 0;
  let held = false;
  const enroll = AggregateChain.prototype.enrollAggregateReleases;
  vi.spyOn(
    AggregateChain.prototype,
    'enrollAggregateReleases',
  ).mockImplementation(async function (this: AggregateChain) {
    if (this.key.aggregateId !== 'acme') return enroll.call(this);
    enrollments++;
    const result = await enroll.call(this);
    held = true;
    await hold.promise;
    return result;
  });
  const commit = acceptHostedSuccessor(candidate, pins);
  try {
    await expect.poll(() => held).toBe(true);

    // 2 — Observe the public request reaching its durable retry preparation.
    let retryPrepared = false;
    await runInDurableObject(catalog(), repo => {
      const commit = repo.recoveryRegistry.commitWithRecovery;
      vi.spyOn(repo.recoveryRegistry, 'commitWithRecovery').mockImplementation(
        transaction =>
          commit(transaction).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                retryPrepared = true;
              }),
            ),
          ),
      );
    });
    const joining = api.initialize({ args: [], traceContext: null });
    await expect.poll(() => retryPrepared).toBe(true);

    // 3 — The pending reply is sufficient for both real callers.
    hold.resolve();
    await commit;
    expect((await joining).result).toMatchObject({ _tag: 'Success' });
    expect(enrollments).toBe(1);
  } finally {
    hold.resolve();
  }
}, 20_000);
