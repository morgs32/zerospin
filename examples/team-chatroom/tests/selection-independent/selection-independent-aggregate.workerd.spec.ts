import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import {
  AggregateVersionRepo,
  ServiceVersionRepo,
} from '@zerospin/owner-release-worker/VersionRepos';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { assert, expect, it } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Read the same exact-release evidence as SystemRepo. */
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { readSelectionReadinessBound } from '../../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { subscribeServiceSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import { verifyServiceSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/verifySelectionOutcomes.ts';
import {
  initializeSelectionSystem,
  rows,
} from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { releaseStorage } from './releaseStorage.ts';
import { system } from './system.ts';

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
    subscribeServiceSelection(binding),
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

it('recovers a fixed sparse Users bound after publisher eviction and newer selected work', async () => {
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
  const serviceChain = Effect.runSync(getServiceChain({ key: service }));
  const aggregateChain = Effect.runSync(
    AggregateChain.getRepo({ key: aggregate }),
  );
  const publisher = await Effect.runPromise(
    getServiceVersionRepo({ key: service }),
  );
  const local = Effect.runSync(ServiceVersionRepo.getRepo({ key: service }));
  const zero = await Effect.runPromise(
    subscribeServiceSelection(binding, 'zero'),
  );
  expect(await Effect.runPromise(zero.catchup)).toBe(0);
  await Effect.runPromise(verifyServiceSelection({ binding, through: 0 }));

  for (const [index, organizationId] of [
    'beacon',
    'beacon',
    'beacon',
    'beacon',
    'acme',
    'beacon',
    'beacon',
    'beacon',
    'beacon',
  ].entries()) {
    expect(
      (
        await serviceChain.executeDirectCommand({
          command: {
            serviceName: 'users',
            serviceVersion: 1,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: JSON.stringify({
              organizationId,
              suffix: String(index + 1),
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  }
  const consuming = await Effect.runPromise(
    getAggregateVersionRepo({ key: aggregate }),
  );
  const localConsumer = Effect.runSync(
    AggregateVersionRepo.getRepo({ key: aggregate }),
  );
  const initializationId = 'sparse';
  const readBound = () =>
    runInDurableObject(local, (_, { storage }) =>
      readSelectionReadinessBound(binding, {
        kv: storage.kv,
        initializationId,
      }),
    );
  // Discard the first successful reply. The publisher already holds both positions.
  await Effect.runPromise(subscribeServiceSelection(binding, initializationId));
  expect(await readBound()).toEqual({
    materializedThrough: 9,
    selectedThrough: 5,
  });
  const recorded = await rows(aggregateChain, 'selectionAssignments');
  expect(recorded.map(row => row.sourceIndex)).not.toContain(9);
  // Block only the later delta's application; admission can still advance.
  await runInDurableObject(localConsumer, (_, { storage: { sql } }) => {
    sql.exec(`CREATE TRIGGER hold_later_profile BEFORE INSERT ON profile
      WHEN NEW.id = 'pro_alice12'
      BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: profile.id'); END`);
  });
  for (const [index, organizationId] of [
    'beacon',
    'beacon',
    'acme',
  ].entries()) {
    expect(
      (
        await serviceChain.executeDirectCommand({
          command: {
            serviceName: 'users',
            serviceVersion: 1,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: JSON.stringify({
              organizationId,
              suffix: String(index + 10),
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  }
  await evictDurableObject(local);
  const { catchup } = await Effect.runPromise(
    subscribeServiceSelection(binding, initializationId),
  );
  expect(await readBound()).toEqual({
    materializedThrough: 9,
    selectedThrough: 5,
  });
  expect(await Effect.runPromise(catchup)).toBe(5);
  await Effect.runPromise(verifyServiceSelection({ binding, through: 5 }));
  expect(await Effect.runPromise(zero.catchup)).toBe(0);
  const latest = await Effect.runPromise(subscribeServiceSelection(binding));
  expect(await Effect.runPromise(latest.catchup)).toBe(12);
  expect(
    (await consuming.readEvaluatedCommand({ aggregateIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-committed-result-missing' },
  });
  await runInDurableObject(localConsumer, (_, { storage: { sql } }) => {
    sql.exec('DROP TRIGGER hold_later_profile');
  });
  await Effect.runPromise(verifyServiceSelection({ binding, through: 12 }));
  expect(
    (await rows(aggregateChain, 'selectionAssignments')).map(
      row => row.sourceIndex,
    ),
  ).toEqual([0, 5, 12]);
  expect(await rows(publisher, 'subscriptions')).toMatchObject([
    { enrolledAt: 0, acknowledgedIndex: 12 },
  ]);
  expect(await rows(publisher, 'pendingChanges')).toEqual([]);
});
