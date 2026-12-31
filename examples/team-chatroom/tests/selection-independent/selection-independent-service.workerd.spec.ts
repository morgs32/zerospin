import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { assert, expect, it } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Read the same exact-release evidence as SystemRepo. */
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { subscribeAggregateSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import { verifyAggregateSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/verifySelectionOutcomes.ts';
import {
  initializeSelectionSystem,
  rows,
} from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { releaseStorage } from './releaseStorage.ts';
import { system } from './system.ts';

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
    subscribeAggregateSelection(binding),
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
      payload: '{}',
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
  expect(await storage.capture()).toMatchObject({
    rows: selectedMembers,
    head: [{ serviceIndex: 2 }],
  });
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
