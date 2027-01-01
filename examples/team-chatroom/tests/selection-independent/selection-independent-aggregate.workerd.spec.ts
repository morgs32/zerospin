import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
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
  const replayed = await storage.capture();
  expect(replayed).toMatchObject({
    rows: [
      { id: 'pro_alice', username: 'Alice' },
      { id: 'pro_bob', username: 'Bob' },
    ],
    head: [{ aggregateIndex: 2 }],
  });
  expect(JSON.stringify(replayed.rows)).not.toContain('organizationId');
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
  expect(
    (
      await env.SYSTEM_REPO.getByName('system').registerAggregate({
        aggregateName: 'organization',
        aggregateId: 'acme',
      })
    ).result._tag,
  ).toBe('Success');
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
  const selected = await Effect.runPromise(read);
  expect(selected).toHaveLength(2);
  expect(JSON.stringify(selected)).not.toContain('organizationId');
  const physical = await releaseStorage(
    local,
    'profile',
    'aggregateVersionChainOutbox',
  ).capture();
  expect(physical.rows).toHaveLength(2);
  for (const row of physical.rows) {
    expect(row).not.toHaveProperty('organizationId');
  }
  expect((await evaluated(3)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-committed-result-missing' },
  });

  held.delete(3);
  // The normal replay capability still applies the finalized suffix.
  expect((await repo.catchupCommands()).result._tag).toBe('Success');
  await verify(2);
}, 20_000);

/*
 * 1. Register an existing subscriber and hold its initial application.
 * 2. Exercise application calls while the real Chain and publisher make progress.
 * 3. Release application and recover the exact grant.
 */
it('fences an existing non-hosted Organization while its required start remains unapplied', async () => {
  const key = {
    systemId: getInstanceSystemId(),
    aggregateName: 'organization',
    aggregateVersion: 2,
    aggregateId: 'acme',
  };
  const catalog = env.SYSTEM_REPO.getByName('system');
  const local = Effect.runSync(AggregateVersionRepo.getRepo({ key }));
  let held = true;
  await holdMaterialization(local, index => held && index === 1);
  const spec = makeSystemSpec({ system });

  // 1 — The declaration and existing instance belong to the real local catalog.
  expect(
    (
      await catalog.registerAggregate({
        aggregateName: key.aggregateName,
        aggregateId: key.aggregateId,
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
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  await expect
    .poll(() => rows(chain, 'selectionAssignments'), { timeout: 10_000 })
    .toMatchObject([
      { inputTag: 'Initial', sourceIndex: 0, destinationIndex: 1 },
    ]);

  // 2 — A committed read and a fresh authorized application command both owe readiness.
  const repo = await Effect.runPromise(getAggregateVersionRepo({ key }));
  const named = await repo.readReleaseApi('profiles', 'all').then(
    value => ({ value }),
    (error: unknown) => ({ error }),
  );
  expect(named).toMatchObject({ error: { code: 'owner-release-not-ready' } });
  const command = {
    aggregateName: key.aggregateName,
    aggregateVersion: key.aggregateVersion,
    aggregateId: key.aggregateId,
    origin: 'direct',
    commandName: 'requestDrain',
    contractVersion: 1,
    payload: '{}',
  } as const;
  expect((await chain.executeDirectCommand({ command })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-not-ready' },
  });
  expect(
    (await repo.readEvaluatedCommand({ aggregateIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-committed-result-missing' },
  });

  // 3 — The same registration opens only after the addressed release applies the start.
  expect(await initialize).toMatchObject({
    error: { message: expect.stringContaining('materializationHead') },
  });
  held = false;
  expect((await catalog.initialize()).result).toMatchObject({
    _tag: 'Success',
    success: [],
  });
  expect(await repo.readReleaseApi('profiles', 'all')).toMatchObject({
    _tag: 'Success',
    success: [],
  });
  expect((await chain.executeDirectCommand({ command })).result).toMatchObject({
    _tag: 'Success',
    success: { _tag: 'Success' },
  });
}, 25_000);

/*
 * 1. Open a fresh instance through its real application pin with the start held.
 * 2. Let the ready sibling use the same interval and admit a later update.
 * 3. Retry the original bound while the later evaluation is held.
 */
it('initializes a new non-hosted Organization on first use through its fixed bound', async () => {
  const systemId = getInstanceSystemId();
  await initializeSelectionSystem(system);
  const key = {
    systemId,
    aggregateName: 'organization',
    aggregateVersion: 2,
    aggregateId: 'fresh',
  };
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  const local = Effect.runSync(AggregateVersionRepo.getRepo({ key }));
  const newer = await Effect.runPromise(getAggregateVersionRepo({ key }));
  const sibling = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...key, aggregateVersion: 1 } }),
  );
  const source = Effect.runSync(
    getServiceChain({
      key: { systemId, serviceName: 'users' },
    }),
  );
  const held = new Set([1, 2]);
  await holdMaterialization(local, index => held.has(index));

  // 1 — The first read must create and apply a real Initial before disclosing profiles.
  const first = await newer.readReleaseApi('profiles', 'all').then(
    value => ({ value }),
    (error: unknown) => ({ error }),
  );
  expect(first).toMatchObject({
    error: { cause: { message: 'test selection application held' } },
  });
  const query = makeQueryDbVersion({ models: { profile } }).findMany(profile);
  expect(
    Exit.findErrorOption(
      await Effect.runPromiseExit(
        getNativeSystemApi(systemId).executeAggregateQuery({ ...key, query }),
      ),
    ),
  ).toMatchObject({
    value: { code: 'zerospin-deployment-system-repo-unavailable' },
  });
  const [start] = await rows(chain, 'selectionAssignments');
  assert(start);
  expect(start).toMatchObject({
    inputTag: 'Initial',
    sourceIndex: 0,
    destinationIndex: 1,
  });

  // 2 — The sibling's readiness depends on its own evaluation, not on the held VersionRepo.
  expect(await sibling.readReleaseApi('profiles', 'all')).toMatchObject({
    _tag: 'Success',
    success: [],
  });
  expect(
    (await sibling.readEvaluatedCommand({ aggregateIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: start.id },
  });
  expect(
    (
      await source.executeDirectCommand({
        command: {
          serviceName: 'users',
          serviceVersion: 1,
          origin: 'direct',
          commandName: 'saveProfiles',
          contractVersion: 1,
          payload: '{"organizationId":"fresh","suffix":"later"}',
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  await expect
    .poll(() => rows(chain, 'selectionAssignments'))
    .toMatchObject([
      start,
      { inputTag: 'Delta', sourceIndex: 1, destinationIndex: 2 },
    ]);
  expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');

  // 3 — Position 2 remains unapplied when the original first-use requirement opens access.
  held.delete(1);
  expect(await newer.readReleaseApi('profiles', 'all')).toMatchObject({
    _tag: 'Success',
    success: [],
  });
  expect(
    (await newer.readEvaluatedCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-committed-result-missing' },
  });
  held.delete(2);
  expect((await newer.catchupCommands(2)).result._tag).toBe('Success');
  expect(await newer.readReleaseApi('profiles', 'all')).toMatchObject({
    _tag: 'Success',
    success: [{ id: 'pro_alicelater' }, { id: 'pro_boblater' }],
  });
}, 20_000);

/*
 * 1. Hold a successful new-instance evaluation in the first selection of A.
 * 2. Advance the publisher and reselect A through B before releasing the reply.
 * 3. Verify fresh readiness through the new bound, then retry it after a no-op registration.
 */
it('refuses a local first-use reply from before an A to B to A catalog change', async () => {
  const spec = await initializeSelectionSystem(system);
  const replacement = makeSystemSpec({
    system: { ...system, aggregates: { team: system.aggregates.team } },
  });
  const systemId = getInstanceSystemId();
  const key = {
    systemId,
    aggregateName: 'organization',
    aggregateVersion: 2,
    aggregateId: 'beacon',
  };
  const catalog = env.SYSTEM_REPO.getByName('system');
  const local = Effect.runSync(AggregateVersionRepo.getRepo({ key }));
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  const source = Effect.runSync(
    getServiceChain({ key: { systemId, serviceName: 'users' } }),
  );
  const repo = await Effect.runPromise(getAggregateVersionRepo({ key }));
  const held = new Set([2, 3]);
  await holdMaterialization(local, index => held.has(index));
  const gate = Promise.withResolvers<void>();
  const evaluate = AggregateVersionRepo.prototype.readEvaluatedCommand;
  let blocked = false;
  const spy = vi
    .spyOn(AggregateVersionRepo.prototype, 'readEvaluatedCommand')
    .mockImplementation(async function (this: AggregateVersionRepo, input) {
      const reply = await evaluate.call(this, input);
      if (
        !blocked &&
        this.key.aggregateName === key.aggregateName &&
        this.key.aggregateVersion === key.aggregateVersion &&
        this.key.aggregateId === key.aggregateId &&
        input.aggregateIndex === 1 &&
        reply.result._tag === 'Success'
      ) {
        blocked = true;
        await gate.promise;
      }
      return reply;
    });
  try {
    // 1 — Let the old request prove its actual initial evaluation.
    const first = repo.readReleaseApi('profiles', 'all').then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    await expect.poll(() => blocked).toBe(true);

    // 2 — The newer update is admitted, but its evaluation stays held in both selections of A.
    expect(
      (
        await source.executeDirectCommand({
          command: {
            serviceName: 'users',
            serviceVersion: 1,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: '{"organizationId":"beacon","suffix":"fresh"}',
          },
        })
      ).result._tag,
    ).toBe('Success');
    await expect
      .poll(() => rows(chain, 'selectionAssignments'))
      .toMatchObject([
        { inputTag: 'Initial', sourceIndex: 0, destinationIndex: 1 },
        { inputTag: 'Delta', sourceIndex: 1, destinationIndex: 2 },
      ]);
    expect(
      (await catalog.registerSystemSpec({ spec: replacement })).result._tag,
    ).toBe('Success');
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    gate.resolve();
    expect(await first).toMatchObject({
      error: { code: 'owner-release-not-ready' },
    });

    // 3 — The stale reply granted nothing. A fresh attempt owes index 2, and a no-op keeps that bound.
    const newer = await repo.readReleaseApi('profiles', 'all').then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    expect(newer).toMatchObject({
      error: { cause: { message: 'test selection application held' } },
    });
    expect(
      (
        await source.executeDirectCommand({
          command: {
            serviceName: 'users',
            serviceVersion: 1,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: '{"organizationId":"beacon","suffix":"suffix"}',
          },
        })
      ).result._tag,
    ).toBe('Success');
    await expect
      .poll(() => rows(chain, 'selectionAssignments'))
      .toMatchObject([
        { sourceIndex: 0 },
        { sourceIndex: 1 },
        { sourceIndex: 2, destinationIndex: 3 },
      ]);
    // The production binding narrows the RPC surface. Workerd still owns the stub.
    await evictDurableObject(catalog as typeof catalog & DurableObjectStub);
    const afterEviction = await repo.readReleaseApi('profiles', 'all').then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    expect(afterEviction).toMatchObject({
      error: { cause: { message: 'test selection application held' } },
    });
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    held.delete(2);
    expect(await repo.readReleaseApi('profiles', 'all')).toMatchObject({
      _tag: 'Success',
      success: [{ id: 'pro_alicefresh' }, { id: 'pro_bobfresh' }],
    });
    expect(
      (await repo.readEvaluatedCommand({ aggregateIndex: 3 })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-committed-result-missing' },
    });
  } finally {
    gate.resolve();
    spy.mockRestore();
  }
}, 20_000);
