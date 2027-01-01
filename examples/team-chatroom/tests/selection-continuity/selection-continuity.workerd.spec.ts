import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
/* oxlint-disable eslint/no-restricted-imports -- Read admitted commands and their exact VersionRepo evaluations. */
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset, runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, assert, expect, it, vi } from 'vitest';

import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import {
  subscribeAggregateSelection,
  subscribeServiceSelection,
} from '../../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import {
  verifyAggregateSelection,
  verifyServiceSelection,
} from '../../../../packages/system-worker/src/SystemRepo/initialize/verifySelectionOutcomes.ts';
import { markReleaseRetired } from '../../../../packages/system-worker/src/SystemRepo/retireRelease/retiredRelease.ts';
import { selectionReadinessKey } from '../../../../packages/system-worker/src/SystemRepo/selectionReadiness.ts';
import {
  initializeSelectionSystem,
  rows,
} from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { searchV1 } from './searchV1.ts';
import { searchV3 } from './searchV3.ts';
import { searchV7 } from './searchV7.ts';
import { system } from './system.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('Users → Acme: V3 reuses the V1 start across a V2 without the subscription', async () => {
  const spec = await initializeSelectionSystem(system);
  expect(
    spec.aggregates.organization?.releases[2]?.subscriptions,
  ).toBeUndefined();
  const systemId = getInstanceSystemId();
  const acme = {
    systemId,
    aggregateName: 'organization',
    aggregateVersion: 1,
    aggregateId: 'acme',
  };
  const users = { systemId, serviceName: 'users', serviceVersion: 1 };
  const chain = Effect.runSync(AggregateChain.getRepo({ key: acme }));
  const source = Effect.runSync(getServiceChain({ key: users }));
  const publisher = await Effect.runPromise(
    getServiceVersionRepo({ key: users }),
  );
  const [binding] = getServiceSelectionSubscriptions(spec, acme);
  assert(binding);
  const { catchup } = await Effect.runPromise(
    subscribeServiceSelection(binding),
  );
  expect(await Effect.runPromise(catchup)).toBe(0);
  await Effect.runPromise(verifyServiceSelection({ binding, through: 0 }));
  const initial = await rows(chain, 'selectionAssignments');
  expect(initial).toMatchObject([{ sourceIndex: 0, destinationIndex: 1 }]);
  const readded = { ...binding, aggregateVersion: 3 };
  const successor = await Effect.runPromise(
    subscribeServiceSelection(readded, 're-added-organization'),
  );
  expect(await Effect.runPromise(successor.catchup)).toBe(0);
  expect(await rows(chain, 'selectionAssignments')).toEqual(initial);
  expect(await rows(publisher, 'subscriptions')).toMatchObject([
    { ...binding, enrolledAt: 0, acknowledgedIndex: 0 },
  ]);
  await Effect.runPromise(
    verifyServiceSelection({ binding: readded, through: 0 }),
  );
  expect(
    (
      await chain.getServiceSelectionAssignments({
        source: users,
        binding: { ...binding, aggregateVersion: 2 },
        through: 0,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'selection-binding-mismatch' },
  });
  const retry = await chain.admitServiceSelection({
    source: users,
    binding: readded,
    inputs: [
      {
        _tag: 'Initial',
        sourceIndex: 0,
        changes: { upserted: [], deleted: [] },
      },
    ],
  });
  expect(retry.result).toMatchObject({
    _tag: 'Success',
    success: [{ id: initial[0]!.id, sourceIndex: 0, destinationIndex: 1 }],
  });
  expect(
    (
      await chain.admitServiceSelection({
        source: users,
        binding: readded,
        inputs: [
          {
            _tag: 'Initial',
            sourceIndex: 1,
            changes: { upserted: [], deleted: [] },
          },
        ],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'selection-initial-conflict' },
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
          payload: '{"organizationId":"acme","suffix":""}',
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  expect(await Effect.runPromise(catchup)).toBe(1);
  const assignments = await rows(chain, 'selectionAssignments');
  expect(assignments).toMatchObject([
    initial[0],
    { sourceIndex: 1, destinationIndex: 2 },
  ]);
  expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
  for (const [aggregateVersion, operationCount] of [
    [1, 2],
    [2, 0],
    [3, 2],
  ] as const) {
    const repo = await Effect.runPromise(
      getAggregateVersionRepo({
        key: { ...acme, aggregateVersion },
      }),
    );
    expect((await repo.catchupCommands(2)).result._tag).toBe('Success');
    const { result } = await repo.readEvaluatedCommand({ aggregateIndex: 2 });
    assert(result._tag === 'Success' && result.success);
    expect(result.success).toMatchObject({
      id: assignments[1]!.id,
      commandName: 'applySubscriptionDelta',
    });
    expect(result.success.operations).toHaveLength(operationCount);
  }
});

it('Team → Users: V3 reuses the V1 start across a V2 without the subscription', async () => {
  const spec = await initializeSelectionSystem(system);
  expect(spec.services.users?.releases[2]?.subscriptions).toBeUndefined();
  const systemId = getInstanceSystemId();
  const team = {
    systemId,
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'acme',
  };
  const users = { systemId, serviceName: 'users', serviceVersion: 1 };
  const source = Effect.runSync(AggregateChain.getRepo({ key: team }));
  const chain = Effect.runSync(getServiceChain({ key: users }));
  const publisher = await Effect.runPromise(
    getAggregateVersionRepo({ key: team }),
  );
  const [binding] = getAggregateSelectionSubscriptions(spec, team);
  assert(binding);
  const { catchup } = await Effect.runPromise(
    subscribeAggregateSelection(binding),
  );
  expect(await Effect.runPromise(catchup)).toBe(0);
  await Effect.runPromise(verifyAggregateSelection({ binding, through: 0 }));
  const initial = await rows(chain, 'selectionAssignments');
  expect(initial).toMatchObject([{ sourceIndex: 0, destinationIndex: 1 }]);
  const readded = { ...binding, serviceVersion: 3 };
  const successor = await Effect.runPromise(
    subscribeAggregateSelection(readded, 're-added-users'),
  );
  expect(await Effect.runPromise(successor.catchup)).toBe(0);
  expect(await rows(chain, 'selectionAssignments')).toEqual(initial);
  expect(await rows(publisher, 'subscriptions')).toMatchObject([
    { ...binding, enrolledAt: 0, acknowledgedIndex: 0 },
  ]);
  await Effect.runPromise(
    verifyAggregateSelection({ binding: readded, through: 0 }),
  );
  expect(
    (
      await chain.getAggregateSelectionAssignments({
        source: team,
        binding: { ...binding, serviceVersion: 2 },
        through: 0,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'selection-binding-mismatch' },
  });
  const retry = await chain.admitAggregateSelection({
    source: team,
    binding: readded,
    inputs: [
      {
        _tag: 'Initial',
        sourceIndex: 0,
        changes: { upserted: [], deleted: [] },
      },
    ],
  });
  expect(retry.result).toMatchObject({
    _tag: 'Success',
    success: [{ id: initial[0]!.id, sourceIndex: 0, destinationIndex: 1 }],
  });
  expect(
    (
      await chain.admitAggregateSelection({
        source: team,
        binding: readded,
        inputs: [
          {
            _tag: 'Initial',
            sourceIndex: 1,
            changes: { upserted: [], deleted: [] },
          },
        ],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'selection-initial-conflict' },
  });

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
          payload: '{"suffix":""}',
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  expect(await Effect.runPromise(catchup)).toBe(1);
  const assignments = await rows(chain, 'selectionAssignments');
  expect(assignments).toMatchObject([
    initial[0],
    { sourceIndex: 1, destinationIndex: 2 },
  ]);
  expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
  for (const [serviceVersion, operationCount] of [
    [1, 2],
    [2, 0],
    [3, 2],
  ] as const) {
    const repo = await Effect.runPromise(
      getServiceVersionRepo({
        key: { ...users, serviceVersion },
      }),
    );
    expect((await repo.catchupCommands(2)).result._tag).toBe('Success');
    const { result } = await repo.readEvaluatedCommand({ serviceIndex: 2 });
    assert(result._tag === 'Success' && result.success);
    expect(result.success).toMatchObject({
      id: assignments[1]!.id,
      commandName: 'applySubscriptionDelta',
    });
    expect(result.success.operations).toHaveLength(operationCount);
  }
});

it('keeps the first V3 enrollment when the next catalog lists a sibling V7 instead', async () => {
  const spec = await initializeSelectionSystem(system);
  const { releases } = system.aggregates.organization;
  const catalog = env.SYSTEM_REPO.getByName('system');
  const earlier = makeSystemSpec({
    system: makeSystem({
      ...system,
      aggregates: {
        ...system.aggregates,
        organization: {
          releases: { 1: releases[1], 2: releases[2], 3: releases[3] },
        },
      },
    }),
  });
  expect(
    (await catalog.registerSystemSpec({ spec: earlier })).result._tag,
  ).toBe('Success');
  const systemId = getInstanceSystemId();
  const acme = {
    systemId,
    aggregateName: 'organization',
    aggregateVersion: 1,
    aggregateId: 'acme',
  };
  const [declared] = getServiceSelectionSubscriptions(spec, acme);
  assert(declared);
  const first = { ...declared, aggregateVersion: 3 };
  const opening = await Effect.runPromise(
    subscribeServiceSelection(first, 'v3-first'),
  );
  expect(await Effect.runPromise(opening.catchup)).toBe(0);
  await Effect.runPromise(
    verifyServiceSelection({ binding: first, through: 0 }),
  );
  const publisher = await Effect.runPromise(
    getServiceVersionRepo({
      key: { systemId, serviceName: 'users', serviceVersion: 1 },
    }),
  );
  const chain = Effect.runSync(AggregateChain.getRepo({ key: acme }));
  const enrollment = await rows(publisher, 'subscriptions');
  expect(enrollment).toMatchObject([
    { ...first, enrolledAt: 0, acknowledgedIndex: 0 },
  ]);
  const history = await rows(chain, 'selectionAssignments');
  expect(history).toMatchObject([
    { ...first, sourceIndex: 0, destinationIndex: 1 },
  ]);

  const next = makeSystemSpec({
    system: makeSystem({
      ...system,
      aggregates: {
        ...system.aggregates,
        organization: {
          releases: { 1: releases[1], 2: releases[2], 7: releases[7] },
        },
      },
    }),
  });
  expect(next.aggregates.organization?.releases[3]).toBeUndefined();
  expect((await catalog.registerSystemSpec({ spec: next })).result._tag).toBe(
    'Success',
  );
  const v7 = { ...declared, aggregateVersion: 7 };
  const reusing = await Effect.runPromise(
    subscribeServiceSelection(v7, 'v7-first'),
  );
  expect(await Effect.runPromise(reusing.catchup)).toBe(0);
  await Effect.runPromise(verifyServiceSelection({ binding: v7, through: 0 }));
  expect(await rows(publisher, 'subscriptions')).toEqual(enrollment);
  expect(await rows(chain, 'selectionAssignments')).toEqual(history);
});

it('registers a new Team for a ready omitted Service even if its earlier sibling is pending', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (repo, { storage }) => {
    const setAlarm = storage.setAlarm.bind(storage);
    vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
      setAlarm(Date.now() + 60_000),
    );
    const earlier = makeSystemSpec({
      system: makeSystem({
        name: system.name,
        aggregates: { team: system.aggregates.team },
        services: { search: { releases: { 1: searchV1, 7: searchV7 } } },
      }),
    });
    expect((await repo.registerSystemSpec({ spec: earlier })).result._tag).toBe(
      'Success',
    );
    storage.kv.put(
      selectionReadinessKey({ serviceName: 'search', serviceVersion: 7 }),
      'ready',
    );
    const deploying = makeSystemSpec({
      system: makeSystem({
        name: system.name,
        aggregates: { team: system.aggregates.team },
        services: {
          search: { releases: { 1: searchV1, 3: searchV3, 7: searchV7 } },
        },
      }),
    });
    expect(
      (await repo.registerSystemSpec({ spec: deploying })).result._tag,
    ).toBe('Success');
    storage.kv.put(
      selectionReadinessKey({ serviceName: 'search', serviceVersion: 3 }),
      'pending',
    );
    const superseding = makeSystemSpec({
      system: makeSystem({
        name: system.name,
        aggregates: { team: system.aggregates.team },
        services: {},
      }),
    });
    expect(
      (await repo.registerSystemSpec({ spec: superseding })).result._tag,
    ).toBe('Success');

    expect(
      (
        await repo.registerAggregate({
          aggregateName: 'team',
          aggregateId: 'atlas',
        })
      ).result._tag,
    ).toBe('Success');
    expect([
      ...Array.from(
        storage.kv.list({ prefix: 'pending-selection-enrollment/aggregate/' }),
        ([, binding]) => binding,
      ),
    ]).toMatchObject([
      {
        aggregateName: 'team',
        aggregateId: 'atlas',
        aggregateVersion: 2,
        serviceName: 'search',
        serviceVersion: 7,
        actorName: 'directoryPublisher',
      },
    ]);
  });
});

it('registers an Organization for its ready omitted successor after the canonical binding retires', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const { releases } = system.aggregates.organization;
  await runInDurableObject(catalog, async (repo, { storage }) => {
    const setAlarm = storage.setAlarm.bind(storage);
    vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
      setAlarm(Date.now() + 60_000),
    );
    const earlier = makeSystemSpec({
      system: makeSystem({
        ...system,
        aggregates: {
          ...system.aggregates,
          organization: {
            releases: { 1: releases[1], 2: releases[2], 7: releases[7] },
          },
        },
      }),
    });
    expect((await repo.registerSystemSpec({ spec: earlier })).result._tag).toBe(
      'Success',
    );
    storage.kv.put(
      selectionReadinessKey({
        aggregateName: 'organization',
        aggregateVersion: 7,
      }),
      'ready',
    );
    const deploying = makeSystemSpec({ system });
    expect(
      (await repo.registerSystemSpec({ spec: deploying })).result._tag,
    ).toBe('Success');
    storage.kv.put(
      selectionReadinessKey({
        aggregateName: 'organization',
        aggregateVersion: 3,
      }),
      'pending',
    );
    const superseding = makeSystemSpec({
      system: makeSystem({
        name: system.name,
        aggregates: { team: system.aggregates.team },
        services: system.services,
      }),
    });
    expect(
      (await repo.registerSystemSpec({ spec: superseding })).result._tag,
    ).toBe('Success');
    markReleaseRetired(storage.kv, {
      aggregateName: 'organization',
      aggregateVersion: 1,
    });

    expect(
      (
        await repo.registerAggregate({
          aggregateName: 'organization',
          aggregateId: 'atlas',
        })
      ).result._tag,
    ).toBe('Success');
    expect([
      ...Array.from(
        storage.kv.list({ prefix: 'pending-selection-enrollment/service/' }),
        ([, binding]) => binding,
      ),
    ]).toMatchObject([
      {
        aggregateName: 'organization',
        aggregateId: 'atlas',
        aggregateVersion: 7,
        serviceName: 'users',
        serviceVersion: 1,
        actorName: 'memberProfilePublisher',
      },
    ]);
  });
});
