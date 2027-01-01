import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset } from 'cloudflare:test';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, assert, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Read the same exact-release evidence as SystemRepo. */
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { subscribeServiceSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import { verifyServiceSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/verifySelectionOutcomes.ts';
import {
  initializeSelectionSystem,
  rows,
} from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { exposed as profile } from '../selection/exposedProfileV1.ts';

import { holdMaterialization, releaseStorage } from './releaseStorage.ts';
import { system } from './system.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('Users → Acme: replays the same admitted update on both releases despite a partial-write failure', async () => {
  const spec = await initializeSelectionSystem(system);
  const systemId = getInstanceSystemId();
  const aggregate = {
    systemId,
    aggregateName: 'organization',
    aggregateVersion: 1,
    aggregateId: 'acme',
  };
  const service = { systemId, serviceName: 'users', serviceVersion: 1 };
  const [binding] = getServiceSelectionSubscriptions(spec, aggregate);
  assert(binding);
  const aggregateChain = Effect.runSync(
    AggregateChain.getRepo({ key: aggregate }),
  );
  const serviceChain = Effect.runSync(getServiceChain({ key: service }));
  const publisher = await Effect.runPromise(
    getServiceVersionRepo({ key: service }),
  );
  const healthy = await Effect.runPromise(
    getAggregateVersionRepo({ key: aggregate }),
  );
  const stalledKey = { ...aggregate, aggregateVersion: 2 };
  const stalled = await Effect.runPromise(
    getAggregateVersionRepo({ key: stalledKey }),
  );
  const local = Effect.runSync(
    AggregateVersionRepo.getRepo({ key: stalledKey }),
  );
  const storage = releaseStorage(
    local,
    'profile',
    'aggregateVersionChainOutbox',
  );
  const subscriptions = () => rows(publisher, 'subscriptions');
  const assignments = () => rows(aggregateChain, 'selectionAssignments');
  const evaluated = () => healthy.readEvaluatedCommand({ aggregateIndex: 2 });
  const verify = (through: number, aggregateVersion: number) =>
    verifyServiceSelection({ binding, through, aggregateVersion });

  // Start both releases at the same empty selection before injecting the fault.
  const { catchup } = await Effect.runPromise(
    subscribeServiceSelection({ binding, authorize: () => Effect.void }),
  );
  expect(await Effect.runPromise(catchup)).toBe(0);
  await Effect.runPromise(verify(0, 1));
  await Effect.runPromise(verify(0, 2));
  const baseline = await assignments();
  expect(baseline).toMatchObject([{ sourceIndex: 0, destinationIndex: 1 }]);
  await expect.poll(async () => (await storage.capture()).pending).toEqual([]);
  const before = await storage.capture();
  expect(before.rows).toEqual([]);
  expect(before.head).toMatchObject([{ aggregateIndex: 1 }]);
  await storage.stall();

  const authored = await serviceChain.executeDirectCommand({
    command: {
      serviceName: service.serviceName,
      serviceVersion: service.serviceVersion,
      origin: 'direct',
      commandName: 'saveProfiles',
      contractVersion: 1,
      payload: '{"organizationId":"acme","suffix":""}',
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
  const { result } = await aggregateChain.getAggregateCommand({
    aggregateIndex: 2,
  });
  assert(
    result._tag === 'Success' && result.success?.origin === 'subscription',
  );
  const command = result.success;
  expect(command).toMatchObject({
    id: admitted[1]!.id,
    aggregateIndex: 2,
    admittedAt: expect.any(Date),
    origin: 'subscription',
    contractVersion: 1,
    commandName: 'applySubscriptionDelta',
    publisherName: service.serviceName,
    publisherVersion: service.serviceVersion,
    sourceIndex: 1,
    payload: {
      subscription: binding.namespace,
      previousSourceIndex: 0,
      upserted: [
        { id: 'pro_alice', username: 'Alice' },
        { id: 'pro_bob', username: 'Bob' },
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
  const healthyResources = await healthy.getRepoTableRows({
    tableName: 'profile',
  });
  expect(healthyResources.result).toMatchObject({
    _tag: 'Success',
    success: {
      rows: [
        { id: 'pro_alice', username: 'Alice' },
        { id: 'pro_bob', username: 'Bob' },
      ],
    },
  });
  expect(
    (await healthy.getRepoTableRows({ tableName: 'materializationHead' }))
      .result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ aggregateIndex: 2 }] },
  });
  await Effect.runPromise(verify(1, 1));
  expect(
    Exit.findErrorOption(await Effect.runPromiseExit(verify(1, 2))),
  ).toMatchObject({ value: { code: 'operation-unique-conflict' } });
  expect(await storage.capture()).toEqual(before);
  expect(
    (await stalled.readEvaluatedCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-committed-result-missing' },
  });

  // Retry from Chain history, not the publisher. V1 keeps its original evaluation.
  await storage.resume();
  await Effect.runPromise(verify(1, 2));
  expect(await storage.capture()).toMatchObject({
    rows: [
      { id: 'pro_alice', username: 'Alice' },
      { id: 'pro_bob', username: 'Bob' },
    ],
    head: [{ aggregateIndex: 2 }],
  });
  expect(
    (await stalled.readEvaluatedCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject(healthyEvaluation);
  expect((await evaluated()).result).toEqual(healthyEvaluation);
  expect(await assignments()).toEqual(admitted);
  expect(await subscriptions()).toMatchObject([
    { ...binding, enrolledAt: 0, acknowledgedIndex: 1 },
  ]);
  expect(await rows(publisher, 'pendingChanges')).toEqual([]);
});

it('Users → Organization: a cold consumer replays only the fixed readiness prefix', async () => {
  const spec = await initializeSelectionSystem(system);
  const systemId = getInstanceSystemId();
  const key = {
    systemId,
    aggregateName: 'organization',
    aggregateVersion: 2,
    aggregateId: 'acme',
  };
  const sourceKey = { systemId, serviceName: 'users', serviceVersion: 1 };
  const [binding] = getServiceSelectionSubscriptions(spec, {
    ...key,
    aggregateVersion: 1,
  });
  assert(binding);
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  const source = Effect.runSync(getServiceChain({ key: sourceKey }));
  const publisher = await Effect.runPromise(
    getServiceVersionRepo({ key: sourceKey }),
  );
  const local = Effect.runSync(AggregateVersionRepo.getRepo({ key }));
  const repo = await Effect.runPromise(getAggregateVersionRepo({ key }));
  const verify = (through: number) =>
    Effect.runPromise(
      verifyServiceSelection({ binding, through, aggregateVersion: 2 }),
    );
  const evaluated = (aggregateIndex: number) =>
    repo.readEvaluatedCommand({ aggregateIndex });
  const { catchup } = await Effect.runPromise(
    subscribeServiceSelection({ binding, authorize: () => Effect.void }),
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
            serviceName: 'users',
            serviceVersion: 1,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: JSON.stringify({ organizationId: 'acme', suffix }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    if (suffix === 'first') {
      const first = await Effect.runPromise(
        subscribeServiceSelection({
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
    failure: { code: 'aggregate-committed-result-missing' },
  });

  await evictDurableObject(local);
  await holdMaterialization(local, index => held.has(index));
  const retry = await Effect.runPromise(
    subscribeServiceSelection({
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
    failure: { code: 'aggregate-committed-result-missing' },
  });
  const db = makeQueryDbVersion({ models: { profile } });
  const read = getNativeSystemApi(systemId).executeAggregateQuery({
    ...key,
    query: db.findMany(profile),
  });
  expect(await Effect.runPromise(read)).toHaveLength(2);
  expect((await evaluated(3)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-committed-result-missing' },
  });

  held.delete(3);
  // The normal replay capability still applies the finalized suffix.
  expect((await repo.catchupCommands()).result._tag).toBe('Success');
  await verify(2);
}, 20_000);
