import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, assert, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Read the same exact-release evidence as SystemRepo. */
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { subscribeAggregateSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import { verifyAggregateSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/verifySelectionOutcomes.ts';
import {
  initializeSelectionSystem,
  rows,
} from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { exposedMembershipV1 } from './exposedMembershipV1.ts';
import { holdMaterialization, releaseStorage } from './releaseStorage.ts';
import { system } from './system.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('Team → Users: replays the same admitted update on both releases despite a partial-write failure', async () => {
  const spec = await initializeSelectionSystem(system);
  const systemId = getInstanceSystemId();
  const aggregate = {
    systemId,
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'acme',
  };
  const service = { systemId, serviceName: 'users', serviceVersion: 1 };
  const [binding] = getAggregateSelectionSubscriptions(spec, aggregate);
  assert(binding);
  const aggregateChain = Effect.runSync(
    AggregateChain.getRepo({ key: aggregate }),
  );
  const serviceChain = Effect.runSync(getServiceChain({ key: service }));
  const publisher = await Effect.runPromise(
    getAggregateVersionRepo({ key: aggregate }),
  );
  const healthy = await Effect.runPromise(
    getServiceVersionRepo({ key: service }),
  );
  const stalledKey = { ...service, serviceVersion: 2 };
  const stalled = await Effect.runPromise(
    getServiceVersionRepo({ key: stalledKey }),
  );
  const local = Effect.runSync(ServiceVersionRepo.getRepo({ key: stalledKey }));
  const storage = releaseStorage(
    local,
    'membership',
    'serviceVersionChainOutbox',
  );
  const subscriptions = () => rows(publisher, 'subscriptions');
  const assignments = () => rows(serviceChain, 'selectionAssignments');
  const evaluated = () => healthy.readEvaluatedCommand({ serviceIndex: 2 });
  const verify = (through: number, serviceVersion: number) =>
    verifyAggregateSelection({ binding, through, serviceVersion });

  // Start both releases at the same empty selection before injecting the fault.
  const { catchup } = await Effect.runPromise(
    subscribeAggregateSelection({ binding, authorize: () => Effect.void }),
  );
  expect(await Effect.runPromise(catchup)).toBe(0);
  await Effect.runPromise(verify(0, 1));
  await Effect.runPromise(verify(0, 2));
  const baseline = await assignments();
  expect(baseline).toMatchObject([{ sourceIndex: 0, destinationIndex: 1 }]);
  await expect.poll(async () => (await storage.capture()).pending).toEqual([]);
  const before = await storage.capture();
  expect(before.rows).toEqual([]);
  expect(before.head).toMatchObject([{ serviceIndex: 1 }]);
  await storage.stall();

  const authored = await aggregateChain.executeDirectCommand({
    command: {
      aggregateName: aggregate.aggregateName,
      aggregateVersion: aggregate.aggregateVersion,
      aggregateId: aggregate.aggregateId,
      origin: 'direct',
      commandName: 'addMembers',
      contractVersion: 1,
      payload: '{"suffix":""}',
    },
  });
  expect(authored.result).toMatchObject({
    _tag: 'Success',
    success: { _tag: 'Success' },
  });
  expect(await Effect.runPromise(catchup)).toBe(1);
  expect(await subscriptions()).toMatchObject([
    { ...binding, enrolledAt: 0, acknowledgedIndex: 1 },
  ]);
  expect(await rows(publisher, 'pendingChanges')).toEqual([]);

  const admitted = await assignments();
  expect(admitted).toMatchObject([
    baseline[0],
    { sourceIndex: 1, destinationIndex: 2, id: expect.stringMatching(/^cmd_/) },
  ]);
  const { result } = await serviceChain.getServiceCommand({ serviceIndex: 2 });
  assert(
    result._tag === 'Success' && result.success?.origin === 'subscription',
  );
  const command = result.success;
  expect(command).toMatchObject({
    id: admitted[1]!.id,
    serviceIndex: 2,
    admittedAt: expect.any(Date),
    origin: 'subscription',
    contractVersion: 1,
    commandName: 'applySubscriptionDelta',
    publisherName: aggregate.aggregateName,
    publisherVersion: aggregate.aggregateVersion,
    sourceIndex: 1,
    payload: {
      subscription: binding.namespace,
      previousSourceIndex: 0,
      sourceAggregateId: 'acme',
      upserted: [
        { id: 'mem_alice', userId: 'alice' },
        { id: 'mem_bob', userId: 'bob' },
      ],
      deleted: [],
    },
  });

  // The healthy release advances via Chain fanout, without a catch-up request.
  await expect.poll(evaluated, { timeout: 10_000 }).toMatchObject({
    result: {
      _tag: 'Success',
      success: {
        ...command,
        operations: [
          { operationIndex: 0, operationName: 'create' },
          { operationIndex: 1, operationName: 'create' },
        ],
        outcome: { _tag: 'Success', finalizedAt: command.admittedAt },
      },
    },
  });
  const healthyEvaluation = (await evaluated()).result;
  const selectedMembers = [
    { id: 'mem_4:acme:mem_alice', userId: 'alice' },
    { id: 'mem_4:acme:mem_bob', userId: 'bob' },
  ];
  const healthyResources = await healthy.getRepoTableRows({
    tableName: 'membership',
  });
  expect(healthyResources.result).toMatchObject({
    _tag: 'Success',
    success: {
      rows: selectedMembers,
    },
  });
  expect(
    (await healthy.getRepoTableRows({ tableName: 'materializationHead' }))
      .result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ serviceIndex: 2 }] },
  });
  await Effect.runPromise(verify(1, 1));
  expect(
    Exit.findErrorOption(await Effect.runPromiseExit(verify(1, 2))),
  ).toMatchObject({ value: { code: 'operation-unique-conflict' } });
  expect(await storage.capture()).toEqual(before);
  expect(
    (await stalled.readEvaluatedCommand({ serviceIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-committed-result-missing' },
  });

  // Retry from Chain history, not the publisher. V1 keeps its original evaluation.
  await storage.resume();
  await Effect.runPromise(verify(1, 2));
  const replayed = await storage.capture();
  expect(replayed).toMatchObject({
    rows: selectedMembers,
    head: [{ serviceIndex: 2 }],
  });
  expect(JSON.stringify(replayed.rows)).not.toContain('internalNote');
  expect(
    (await stalled.readEvaluatedCommand({ serviceIndex: 2 })).result,
  ).toMatchObject(healthyEvaluation);
  expect((await evaluated()).result).toEqual(healthyEvaluation);
  expect(await assignments()).toEqual(admitted);
  expect(await subscriptions()).toMatchObject([
    { ...binding, enrolledAt: 0, acknowledgedIndex: 1 },
  ]);
  expect(await rows(publisher, 'pendingChanges')).toEqual([]);
});

it('Team → Users: a cold consumer replays only the fixed readiness prefix', async () => {
  const spec = await initializeSelectionSystem(system);
  const systemId = getInstanceSystemId();
  const key = { systemId, serviceName: 'users', serviceVersion: 2 };
  const sourceKey = {
    systemId,
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'acme',
  };
  const [binding] = getAggregateSelectionSubscriptions(spec, sourceKey);
  assert(binding);
  const chain = Effect.runSync(getServiceChain({ key }));
  const source = Effect.runSync(AggregateChain.getRepo({ key: sourceKey }));
  const publisher = await Effect.runPromise(
    getAggregateVersionRepo({ key: sourceKey }),
  );
  const local = Effect.runSync(ServiceVersionRepo.getRepo({ key }));
  const repo = await Effect.runPromise(getServiceVersionRepo({ key }));
  const verify = (through: number) =>
    Effect.runPromise(
      verifyAggregateSelection({ binding, through, serviceVersion: 2 }),
    );
  const evaluated = (serviceIndex: number) =>
    repo.readEvaluatedCommand({ serviceIndex });
  const { catchup } = await Effect.runPromise(
    subscribeAggregateSelection({ binding, authorize: () => Effect.void }),
  );
  expect(await Effect.runPromise(catchup)).toBe(0);
  await verify(0);

  // Fail at commit, not at admission. Reinstall the fault after eviction
  // without changing the database schema that cold startup validates.
  const held = new Set([2, 3]);
  await holdMaterialization(local, index => held.has(index));
  const initializationId = 'cold-consumer';
  for (const suffix of ['first', 'later']) {
    expect(
      (
        await source.executeDirectCommand({
          command: {
            aggregateName: 'team',
            aggregateVersion: 2,
            aggregateId: 'acme',
            origin: 'direct',
            commandName: 'addMembers',
            contractVersion: 1,
            payload: JSON.stringify({ suffix }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    if (suffix === 'first') {
      const first = await Effect.runPromise(
        subscribeAggregateSelection({
          binding,
          authorize: () => Effect.void,
          initializationId,
        }),
      );
      expect(await Effect.runPromise(first.catchup)).toBe(1);
      expect(await rows(publisher, 'pendingChanges')).toEqual([]);
    }
  }
  expect(await Effect.runPromise(catchup)).toBe(2);
  expect(await rows(publisher, 'pendingChanges')).toEqual([]);
  expect((await chain.executeCommandsThrough(3)).result._tag).toBe('Success');
  expect(await rows(chain, 'selectionAssignments')).toMatchObject([
    { sourceIndex: 0, destinationIndex: 1 },
    { sourceIndex: 1, destinationIndex: 2 },
    { sourceIndex: 2, destinationIndex: 3 },
  ]);
  expect((await evaluated(2)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-committed-result-missing' },
  });

  await evictDurableObject(local);
  await holdMaterialization(local, index => held.has(index));
  const retry = await Effect.runPromise(
    subscribeAggregateSelection({
      binding,
      authorize: () => Effect.void,
      initializationId,
    }),
  );
  expect(await Effect.runPromise(retry.catchup)).toBe(1);
  held.delete(2);
  await verify(1);
  expect((await evaluated(2)).result).toMatchObject({ _tag: 'Success' });
  expect((await evaluated(3)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-committed-result-missing' },
  });
  const db = makeQueryDbVersion(system.services.users.releases[2]);
  const read = getNativeSystemApi(systemId).executeServiceQuery({
    ...key,
    query: db.findMany(exposedMembershipV1),
  });
  const selected = await Effect.runPromise(read);
  expect(selected).toHaveLength(2);
  expect(JSON.stringify(selected)).not.toContain('internalNote');
  const physical = (await repo.getRepoTableRows({ tableName: 'membership' }))
    .result;
  assert(physical._tag === 'Success');
  expect(physical.success.rows).toHaveLength(2);
  expect(JSON.stringify(physical.success.rows)).not.toContain('internalNote');
  expect((await evaluated(3)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-committed-result-missing' },
  });

  held.delete(3);
  // The normal replay capability still applies the finalized suffix.
  expect((await repo.catchupCommands()).result._tag).toBe('Success');
  await verify(2);
}, 20_000);

/*
 * 1. Register a Team subscriber's catalog and hold the Users release's start.
 * 2. Refuse Users applications while Team and the private stream advance.
 * 3. Recover the original bound and confirm the later application is independent.
 */
it('fences a non-hosted Service until its fixed subscription bound applies', async () => {
  const systemId = getInstanceSystemId();
  const source = {
    systemId,
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'acme',
  };
  const key = { systemId, serviceName: 'users', serviceVersion: 2 };
  const catalog = env.SYSTEM_REPO.getByName('system');
  const local = Effect.runSync(ServiceVersionRepo.getRepo({ key }));
  const held = new Set([1, 2]);
  await holdMaterialization(local, index => held.has(index));
  const spec = makeSystemSpec({ system });

  // 1 — Users@2 must verify the Team start on its own VersionRepo.
  expect(
    (
      await catalog.registerAggregate({
        aggregateName: source.aggregateName,
        aggregateId: source.aggregateId,
      })
    ).result._tag,
  ).toBe('Success');
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  const initialize = catalog.initialize().then(
    reply => ({ reply }),
    (error: unknown) => ({ error }),
  );
  const chain = Effect.runSync(getServiceChain({ key }));
  await expect
    .poll(() => rows(chain, 'selectionAssignments'), { timeout: 10_000 })
    .toMatchObject([
      { inputTag: 'Initial', sourceIndex: 0, destinationIndex: 1 },
    ]);

  // 2 — The release pin and fresh command refuse access, but Team can publish a later update.
  const repo = await Effect.runPromise(getServiceVersionRepo({ key }));
  const named = await repo.readReleaseApi('memberships', 'all').then(
    value => ({ value }),
    (error: unknown) => ({ error }),
  );
  expect(named).toMatchObject({ error: { code: 'owner-release-not-ready' } });
  const command = {
    serviceName: key.serviceName,
    serviceVersion: key.serviceVersion,
    origin: 'direct',
    commandName: 'saveProfiles',
    contractVersion: 1,
    payload: '{"organizationId":"acme","suffix":"premature"}',
  } as const;
  expect((await chain.executeDirectCommand({ command })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-not-ready' },
  });
  expect(await initialize).toMatchObject({
    error: { message: expect.stringContaining('materializationHead') },
  });
  const publisher = Effect.runSync(AggregateChain.getRepo({ key: source }));
  expect(
    (
      await publisher.executeDirectCommand({
        command: {
          aggregateName: source.aggregateName,
          aggregateVersion: source.aggregateVersion,
          aggregateId: source.aggregateId,
          origin: 'direct',
          commandName: 'addMembers',
          contractVersion: 1,
          payload: '{"suffix":"later"}',
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  await expect
    .poll(() => rows(chain, 'selectionAssignments'))
    .toMatchObject([
      { inputTag: 'Initial', sourceIndex: 0, destinationIndex: 1 },
      { inputTag: 'Delta', sourceIndex: 1, destinationIndex: 2 },
    ]);
  expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');

  // 3 — The admitted suffix is still held when the original start opens the read.
  held.delete(1);
  expect((await catalog.initialize()).result).toMatchObject({
    _tag: 'Success',
    success: [],
  });
  expect(await repo.readReleaseApi('memberships', 'all')).toMatchObject({
    _tag: 'Success',
    success: [],
  });
  expect(
    (await repo.readEvaluatedCommand({ serviceIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-committed-result-missing' },
  });
  held.delete(2);
  expect((await repo.catchupCommands(2)).result._tag).toBe('Success');
  expect(await repo.readReleaseApi('memberships', 'all')).toMatchObject({
    _tag: 'Success',
    success: [
      { aggregateId: 'acme', resource: { id: 'mem_alicelater' } },
      { aggregateId: 'acme', resource: { id: 'mem_boblater' } },
    ],
  });
  expect((await chain.executeDirectCommand({ command })).result).toMatchObject({
    _tag: 'Success',
    success: { _tag: 'Success' },
  });
}, 25_000);
