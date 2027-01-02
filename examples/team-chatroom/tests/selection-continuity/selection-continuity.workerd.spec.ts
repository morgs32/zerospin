import {
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
/* oxlint-disable eslint/no-restricted-imports -- Exercise application calls, admitted commands and exact VersionRepo evaluations. */
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { afterEach, assert, expect, it, vi } from 'vitest';

import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { SystemApi } from '../../../../packages/system-worker/src/SystemApi/SystemApi.ts';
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
  activateReleaseRetirements,
  initializeRetirementSpec,
  makeRetirementSpec,
} from '../../../../packages/system-worker/tests/activateReleaseRetirements.ts';
import {
  initializeSelectionSystem,
  rows,
} from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
import { deferAlarm } from '../selection/deferAlarm.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { exposed as profile } from '../selection/exposedProfileV1.ts';

import { searchV1 } from './searchV1.ts';
import { searchV3 } from './searchV3.ts';
import { searchV7 } from './searchV7.ts';
import { system } from './system.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

// 1. Reuse the retained start.
// 2. Compare the delta across the three releases.
// 3. Check trusted admission on the rebuilt release after catalog restart.
it('Users → Acme: V3 reuses the V1 start across a V2 without the subscription', async () => {
  // 1 — Reuse the retained V1 start across the release without a subscription.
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
    subscribeServiceSelection({ binding, authorize: () => Effect.void }),
  );
  expect(await Effect.runPromise(catchup)).toBe(0);
  await Effect.runPromise(verifyServiceSelection({ binding, through: 0 }));
  const initial = await rows(chain, 'selectionAssignments');
  expect(initial).toMatchObject([{ sourceIndex: 0, destinationIndex: 1 }]);
  const readded = { ...binding, aggregateVersion: 3 };
  const successor = await Effect.runPromise(
    subscribeServiceSelection({
      binding: readded,
      authorize: () => Effect.void,
      initializationId: 're-added-organization',
    }),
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
    binding,
    inputs: [
      {
        _tag: 'Initial',
        previousEndCommandId: null,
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
            previousEndCommandId: null,
            sourceIndex: 0,
            changes: { upserted: [], deleted: [] },
          },
        ],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'selection-binding-mismatch' },
  });
  expect(
    (
      await chain.admitServiceSelection({
        source: users,
        binding,
        inputs: [
          {
            _tag: 'Initial',
            previousEndCommandId: null,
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

  // 2 — Evaluate the same private delta under each release.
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

  // 3 — Restart the catalog that resolves the rebuilt release's trusted grants.
  const catalog = exports.SystemRepo.getByName('system');
  await evictDurableObject(catalog);
  const { result: retained } = await catalog.getAcceptedSystemSpec();
  assert(retained._tag === 'Success' && retained.success);
  const release = retained.success.aggregates.organization?.releases[3];
  assert(release?.subscriptions?.memberProfilePublisher);
  for (const name of [
    'startSubscription',
    'applySubscriptionDelta',
    'endSubscription',
  ]) {
    expect(release.contracts).not.toHaveProperty(name);
    expect(release.trustedContracts).not.toHaveProperty(name);
  }
  const address = {
    aggregateName: acme.aggregateName,
    aggregateId: acme.aggregateId,
    aggregateVersion: 3,
  };
  const rebuilt = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...acme, ...address } }),
  );
  const subscribed = await rows(rebuilt, 'profile');
  expect(subscribed).toHaveLength(2);
  const api = new SystemApi(systemId);
  const refused = await api.executeSystemAggregateCommand({
    args: [
      {
        command: {
          ...address,
          origin: 'direct',
          commandName: 'endSubscription',
          contractVersion: 1,
          payload: JSON.stringify({ subscription: 'memberProfilePublisher' }),
        },
      },
    ],
    traceContext: null,
  });
  expect(refused.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-contract-unavailable' },
  });
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 3 })).result,
  ).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect(await rows(rebuilt, 'profile')).toEqual(subscribed);
  const read = prepareReadQuery(
    makeQueryDbVersion(system.aggregates.organization.releases[3]).findMany(
      profile,
    ),
  );
  const { result } = await api.executeAggregateQuery({
    args: [{ ...address, ...read.request }],
    traceContext: null,
  });
  assert(result._tag === 'Success');
  expect(read.mapRows(result.success.rows)).toHaveLength(2);
});

// 1. Reuse the retained start.
// 2. Compare the delta across the three releases.
// 3. Check trusted admission on the rebuilt release after catalog restart.
it('Team → Users: V3 reuses the V1 start across a V2 without the subscription', async () => {
  // 1 — Reuse the retained V1 start across the release without a subscription.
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
    subscribeAggregateSelection({ binding, authorize: () => Effect.void }),
  );
  expect(await Effect.runPromise(catchup)).toBe(0);
  await Effect.runPromise(verifyAggregateSelection({ binding, through: 0 }));
  const initial = await rows(chain, 'selectionAssignments');
  expect(initial).toMatchObject([{ sourceIndex: 0, destinationIndex: 1 }]);
  const readded = { ...binding, serviceVersion: 3 };
  const successor = await Effect.runPromise(
    subscribeAggregateSelection({
      binding: readded,
      authorize: () => Effect.void,
      initializationId: 're-added-users',
    }),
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
    binding,
    inputs: [
      {
        _tag: 'Initial',
        previousEndCommandId: null,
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
            previousEndCommandId: null,
            sourceIndex: 0,
            changes: { upserted: [], deleted: [] },
          },
        ],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'selection-binding-mismatch' },
  });
  expect(
    (
      await chain.admitAggregateSelection({
        source: team,
        binding,
        inputs: [
          {
            _tag: 'Initial',
            previousEndCommandId: null,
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

  // 2 — Evaluate the same private delta under each release.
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

  // 3 — Restart the catalog that resolves the rebuilt release's trusted grants.
  const catalog = exports.SystemRepo.getByName('system');
  await evictDurableObject(catalog);
  const { result: retained } = await catalog.getAcceptedSystemSpec();
  assert(retained._tag === 'Success' && retained.success);
  const release = retained.success.services.users?.releases[3];
  assert(release?.subscriptions?.directoryPublisher);
  for (const name of [
    'startSubscription',
    'applySubscriptionDelta',
    'endSubscription',
  ]) {
    expect(release.contracts).not.toHaveProperty(name);
    expect(release.trustedContracts).not.toHaveProperty(name);
  }
  expect(release.trustedContracts.saveProfiles).toBe(1);
  const address = { serviceName: users.serviceName, serviceVersion: 3 };
  const rebuilt = await Effect.runPromise(
    getServiceVersionRepo({ key: { ...users, ...address } }),
  );
  const subscribed = await rebuilt.getRepoTableRows({
    tableName: 'membership',
  });
  assert(subscribed.result._tag === 'Success');
  expect(subscribed.result.success.rows).toHaveLength(2);
  const api = new SystemApi(systemId);
  const refused = await api.executeServiceCommand({
    args: [
      {
        command: {
          ...address,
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
  });
  expect(refused.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-contract-unavailable' },
  });
  expect((await chain.getServiceCommand({ serviceIndex: 3 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect(
    (await rebuilt.getRepoTableRows({ tableName: 'membership' })).result,
  ).toEqual(subscribed.result);
  const accepted = await api.executeServiceCommand({
    args: [
      {
        command: {
          ...address,
          origin: 'direct',
          commandName: 'saveProfiles',
          contractVersion: 1,
          payload: JSON.stringify({
            organizationId: 'acme',
            suffix: 'after-refusal',
          }),
        },
      },
    ],
    traceContext: null,
  });
  expect(accepted.result).toMatchObject({
    _tag: 'Success',
    success: { _tag: 'Success' },
  });
  expect(
    (await chain.getServiceCommand({ serviceIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      origin: 'direct',
      commandName: 'saveProfiles',
      serviceVersion: 3,
    },
  });
});

// 1. Register V3 and record its enrollment and assignment.
// 2. Omit V3 from the next catalog and verify V7 reuses its enrollment.
it('keeps the first V3 enrollment when the next catalog lists a sibling V7 instead', async () => {
  // 1 — Materialize the initial assignment before replacing the catalog.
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
    subscribeServiceSelection({
      binding: first,
      authorize: () => Effect.void,
      initializationId: 'v3-first',
    }),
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

  // 2 — Check that V7 reads position zero without changing either record.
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
    subscribeServiceSelection({
      binding: v7,
      authorize: () => Effect.void,
      initializationId: 'v7-first',
    }),
  );
  expect(await Effect.runPromise(reusing.catchup)).toBe(0);
  await Effect.runPromise(verifyServiceSelection({ binding: v7, through: 0 }));
  expect(await rows(publisher, 'subscriptions')).toEqual(enrollment);
  expect(await rows(chain, 'selectionAssignments')).toEqual(history);
});

// 1. Register the ready sibling and the pending release.
// 2. Supersede the catalog, then register the Team and inspect its enrollment.
it('registers a new Team for a ready omitted Service even if its earlier sibling is pending', async () => {
  // 1 — Register the ready sibling and the pending release.
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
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

    // 2 — The Team should queue enrollment for ready Search V7.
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

// 1. Register the ready sibling and the pending release.
// 2. Omit the Organization and retire its earlier release.
// 3. Register the new Organization and inspect its enrollment.
it('registers a new Organization for its ready omitted sibling when the earlier release is retired', async () => {
  // 1 — Register the ready sibling and the pending release.
  const catalog = exports.SystemRepo.getByName('system');
  const { releases } = system.aggregates.organization;
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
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

    // 2 — Make V7 the ready candidate outside the serving catalog.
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

    // 3 — Atlas should queue enrollment against Users V1 for Organization V7.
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

// 1. Admit a command before closing admission for the release.
// 2. Execute the admitted command and inspect its pending operation.
// 3. Drain the operation and verify its delivery and retirement evidence.
it('closes a cached ServiceChain grant while a previously admitted command drains', async () => {
  // 1 — Admit a command before closing admission for the release.
  const spec = makeSystemSpec({ system });
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect((await repo.initialize()).result._tag).toBe('Success');
  });
  const release = { serviceName: 'users', serviceVersion: 3 };
  const chain = Effect.runSync(
    getServiceChain({ key: { ...release, systemId: getInstanceSystemId() } }),
  );
  await runInDurableObject(chain, (_, { storage }) => {
    deferAlarm(storage);
  });
  const command = {
    ...release,
    origin: 'direct',
    commandName: 'recordProfiles',
    contractVersion: 1,
    payload: '{"organizationId":"acme","suffix":""}',
  } as const;
  const admitted = (await chain.admitDirectCommand({ command })).result;
  if (admitted._tag === 'Failure') expect.fail(admitted.failure.message);
  expect(await activateReleaseRetirements([release])).toMatchObject({
    _tag: 'Success',
  });
  expect((await catalog.retireReleases([release])).result).toEqual({
    _tag: 'Success',
    success: { status: 'retiring', releases: [release] },
  });
  expect((await catalog.reconcileReleaseUse(release)).result).toMatchObject({
    _tag: 'Success',
    success: [{ status: 'active' }],
  });

  expect((await chain.admitDirectCommand({ command })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
  const registration = await runInDurableObject(catalog, (_, { storage }) =>
    Array.from(
      storage.kv.list<Parameters<typeof catalog.registerReleaseUse>[0]>({
        prefix: 'releaseUse/',
      }),
      ([, use]) => use,
    ).find(
      use =>
        use.repoType === 'ServiceChain' &&
        'serviceVersion' in use.release &&
        use.release.serviceVersion === release.serviceVersion,
    ),
  );
  assert(registration);
  expect(
    (await catalog.registerChainDrain(registration, release)).result,
  ).toEqual({
    _tag: 'Success',
    success: undefined,
  });
  expect(
    (
      await chain.admitFromServiceChain({
        source: {
          systemId: getInstanceSystemId(),
          serviceName: release.serviceName,
        },
        position: {
          sourceIndex: admitted.success.serviceIndex,
          operationIndex: 0,
        },
        command: {
          ...release,
          commandName: command.commandName,
          contractVersion: command.contractVersion,
          payload: command.payload,
        },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });

  // 2 — The committed operation is pending until its owning alarm runs.
  const { serviceIndex } = admitted.success;
  expect(
    (await chain.getServiceCommand({ serviceIndex: serviceIndex + 1 })).result,
  ).toEqual({ _tag: 'Success', success: null });
  expect((await chain.executeCommandsThrough(serviceIndex)).result._tag).toBe(
    'Success',
  );
  const pending = await runInDurableObject(chain, ({ db, schema }) => {
    const { commandOperationOutbox } = schema;
    return db
      .select({
        parentCommandId: commandOperationOutbox.parentCommandId,
        finalizedAt: commandOperationOutbox.finalizedAt,
      })
      .from(commandOperationOutbox)
      .where(
        and(
          eq(commandOperationOutbox.serviceIndex, serviceIndex),
          eq(commandOperationOutbox.operationIndex, 0),
        ),
      )
      .all();
  });
  expect(pending).toEqual([
    { parentCommandId: admitted.success.id, finalizedAt: null },
  ]);
  expect(
    (
      await chain.admitFromServiceChain({
        source: {
          systemId: getInstanceSystemId(),
          serviceName: release.serviceName,
        },
        position: { sourceIndex: serviceIndex, operationIndex: 0 },
        command: {
          ...release,
          commandName: 'saveProfiles',
          contractVersion: 1,
          payload: '{"organizationId":"wrong","suffix":""}',
        },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
  expect(
    (await chain.getServiceCommand({ serviceIndex: serviceIndex + 1 })).result,
  ).toEqual({ _tag: 'Success', success: null });

  // 3 — Run the normal alarm and read the delivered command and drain state.
  expect(await runDurableObjectAlarm(chain)).toBe(true);
  await expect
    .poll(
      async () =>
        (
          await chain.getServiceCommand({
            serviceIndex: serviceIndex + 1,
          })
        ).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        commandName: 'saveProfiles',
        origin: 'operation',
        sourceIndex: serviceIndex,
        operationIndex: 0,
        outcome: { _tag: 'Success' },
      },
    });
  expect(
    (await chain.getServiceCommand({ serviceIndex })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: admitted.success.id, outcome: { _tag: 'Success' } },
  });
  expect(
    (await chain.getServiceCommand({ serviceIndex: serviceIndex + 2 })).result,
  ).toEqual({
    _tag: 'Success',
    success: null,
  });
  const owner = await Effect.runPromise(
    getServiceVersionRepo({
      key: { ...release, systemId: getInstanceSystemId() },
    }),
  );
  const profiles = await rows(owner, 'profile');
  expect(
    profiles.toSorted((a, b) => String(a.id).localeCompare(String(b.id))),
  ).toMatchObject([
    { id: 'pro_alice', organizationId: 'acme', username: 'Alice' },
    { id: 'pro_bob', organizationId: 'acme', username: 'Bob' },
  ]);
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(catalog);
      return (await catalog.retireReleases([release])).result;
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [release] },
    });
  expect(
    (await catalog.registerChainDrain(registration, release)).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
});

// 1. Admit the parent command and close admission for the release.
// 2. Execute the parent and check that fresh operation deliveries are refused.
// 3. Drain the recorded operations and verify both destination histories.
it('drains the recorded Organization operations to its own and a peer Chain during retirement inspection', async () => {
  // 1 — Admit the parent command and close admission for the release.
  const spec = makeSystemSpec({ system });
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect((await repo.initialize()).result._tag).toBe('Success');
  });
  const release = { aggregateName: 'organization', aggregateVersion: 7 };
  const systemId = getInstanceSystemId();
  const chain = Effect.runSync(
    AggregateChain.getRepo({
      key: { ...release, systemId, aggregateId: 'acme' },
    }),
  );
  const peer = Effect.runSync(
    AggregateChain.getRepo({
      key: { ...release, systemId, aggregateId: 'beacon' },
    }),
  );
  for (const repo of [chain, peer]) {
    await runInDurableObject(repo, (_, { storage }) => {
      deferAlarm(storage);
    });
  }
  const command = {
    ...release,
    aggregateId: 'acme',
    origin: 'direct',
    commandName: 'recordOrdinaryMessages',
    contractVersion: 1,
    payload: '{"peer":"beacon"}',
  } as const;
  const admitted = (await chain.admitDirectCommand({ command })).result;
  assert(admitted._tag === 'Success');
  expect(await activateReleaseRetirements([release])).toMatchObject({
    _tag: 'Success',
  });
  expect((await catalog.retireReleases([release])).result).toEqual({
    _tag: 'Success',
    success: { status: 'retiring', releases: [release] },
  });
  expect((await catalog.reconcileReleaseUse(release)).result).toMatchObject({
    _tag: 'Success',
    success: [{ status: 'active' }],
  });
  expect((await chain.admitDirectCommand({ command })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });

  // 2 — The admitted parent still commits, while a new offer to the peer is fenced.
  const { aggregateIndex } = admitted.success;
  expect((await chain.executeCommandsThrough(aggregateIndex)).result._tag).toBe(
    'Success',
  );
  const peerDelivery = {
    position: { sourceIndex: aggregateIndex, operationIndex: 1 },
    command: {
      ...release,
      aggregateId: 'beacon',
      commandName: 'writeOrdinaryMessage',
      contractVersion: 1,
      payload: '{"suffix":"peer","body":"Peer Organization"}',
    },
  };
  // The source verifies the genuine pending operation at this position.
  // A different payload must not let the peer use that retirement authority.
  expect(
    (await chain.inspectAggregateRetirementDrain(peerDelivery)).result,
  ).toEqual({ _tag: 'Success', success: release });
  const peerOwner = await Effect.runPromise(
    getAggregateVersionRepo({
      key: { ...release, systemId, aggregateId: 'beacon' },
    }),
  );
  expect(
    (
      await peer.admitFromAggregateChain({
        ...peerDelivery,
        source: {
          systemId,
          aggregateName: release.aggregateName,
          aggregateId: 'acme',
        },
        command: {
          ...peerDelivery.command,
          payload: '{"suffix":"peer","body":"Wrong payload"}',
        },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
  const peerOperations = await runInDurableObject(peer, ({ db, schema }) =>
    db
      .select({ id: schema.commands.id })
      .from(schema.commands)
      .where(eq(schema.commands.origin, 'operation'))
      .all(),
  );
  expect(peerOperations).toEqual([]);
  expect(
    (await peerOwner.getRepoTableRows({ tableName: 'message' })).result,
  ).toMatchObject({ _tag: 'Success', success: { rows: [] } });

  // 3 — Run the source alarm and check both destinations at the recorded coordinates.
  expect(await runDurableObjectAlarm(chain)).toBe(true);
  for (const { repo, aggregateId, operationIndex } of [
    { repo: chain, aggregateId: 'acme', operationIndex: 0 },
    { repo: peer, aggregateId: 'beacon', operationIndex: 1 },
  ]) {
    await expect
      .poll(async () => {
        const result = (await repo.readReplayPage({ afterIndex: 0 })).result;
        assert(result._tag === 'Success');
        return result.success.rows.filter(
          row => row.commandName === 'writeOrdinaryMessage',
        );
      })
      .toMatchObject([
        {
          sourceIndex: aggregateIndex,
          operationIndex,
          origin: 'operation',
          outcome: { _tag: 'Success' },
        },
      ]);
    const owner = await Effect.runPromise(
      getAggregateVersionRepo({ key: { ...release, systemId, aggregateId } }),
    );
    const messages = (await owner.getRepoTableRows({ tableName: 'message' }))
      .result;
    expect(messages).toMatchObject({
      _tag: 'Success',
      success: {
        rows: [
          aggregateId === 'acme'
            ? { id: 'msg_same', body: 'Same Organization' }
            : { id: 'msg_peer', body: 'Peer Organization' },
        ],
      },
    });
  }
  expect(
    (await chain.getAggregateCommand({ aggregateIndex })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: admitted.success.id, outcome: { _tag: 'Success' } },
  });
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(catalog);
      return (await catalog.retireReleases([release])).result;
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [release] },
    });
});

// 1. Verify Users V1 blocks retirement while V2 omits the subscription.
// 2. Register Users V3, omit it from the current catalog and verify its retained protection.
// 3. Exercise Team while the blocker is active, then retire Users V3 and Team.
it('keeps Team open for the omitted Users V3 that re-adds its exact subscription', async () => {
  // 1 — Verify Users V1 blocks retirement while V2 omits the subscription.
  const catalog = exports.SystemRepo.getByName('system');
  const team = { aggregateName: 'team', aggregateVersion: 2 };
  const aggregateId = 'acme';
  const usersV1 = { serviceName: 'users', serviceVersion: 1 };
  const usersV3 = { serviceName: 'users', serviceVersion: 3 };
  const { releases } = system.services.users;
  const publisherOnly = {
    name: system.name,
    aggregates: { team: system.aggregates.team },
    services: {},
  };
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
    const gap = makeSystemSpec({
      system: makeSystem({
        ...publisherOnly,
        services: { users: { releases: { 1: releases[1], 2: releases[2] } } },
      }),
    });
    expect((await repo.registerSystemSpec({ spec: gap })).result._tag).toBe(
      'Success',
    );
    expect(
      (await repo.registerSystemSpec({ spec: makeRetirementSpec(gap, [team]) }))
        .result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: {
        extra: {
          blockers: [
            { source: usersV1, release: team, binding: 'subscription' },
          ],
        },
      },
    });

    // 2 — With Users V1 retired, only the omitted Users V3 should block Team.
    // Team's release Worker resolves its build against this compiled declaration.
    const restored = makeSystemSpec({ system });
    expect(
      (await repo.registerSystemSpec({ spec: restored })).result._tag,
    ).toBe('Success');
    expect((await repo.getAcceptedSystemSpec(usersV3)).result).toMatchObject({
      _tag: 'Success',
      success: { hash: restored.hash },
    });
    expect((await repo.getExecutableOwnerSpec(usersV3)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'owner-release-not-ready' },
    });
    const omitted = makeSystemSpec({ system: makeSystem(publisherOnly) });
    expect((await repo.registerSystemSpec({ spec: omitted })).result._tag).toBe(
      'Success',
    );
    expect((await repo.getAcceptedSystemSpec()).result).toMatchObject({
      _tag: 'Success',
      success: { hash: omitted.hash, services: {} },
    });
    // Retire the connected consumers and Users V1 in one activation.
    const group = [
      ...[1, 3, 7].map(aggregateVersion => ({
        aggregateName: 'organization',
        aggregateVersion,
      })),
      usersV1,
    ];
    const marked = makeRetirementSpec(restored, group);
    expect((await repo.registerSystemSpec({ spec: marked })).result._tag).toBe(
      'Success',
    );
    await initializeRetirementSpec(repo, storage, marked);
    await repo.alarm();
    expect((await repo.retireReleases(group)).result).toMatchObject({
      _tag: 'Success',
      success: { status: 'retired' },
    });
    const omittedAgain = makeSystemSpec({ system: makeSystem(publisherOnly) });
    expect(
      (await repo.registerSystemSpec({ spec: omittedAgain })).result._tag,
    ).toBe('Success');
    expect(
      (
        await repo.hasAggregate({
          aggregateName: team.aggregateName,
          aggregateId,
        })
      ).result,
    ).toEqual({ _tag: 'Success', success: false });
    expect(Array.from(storage.kv.list({ prefix: 'releaseUse/' }))).toEqual([]);
    expect(
      (
        await repo.registerSystemSpec({
          spec: makeRetirementSpec(omittedAgain, [team]),
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: {
        extra: {
          blockers: [
            { source: usersV3, release: team, binding: 'subscription' },
          ],
        },
      },
    });
  });

  // 3 — Check Team reads and writes while V3 blocks retirement and after V3 retires.
  const publisher = system.aggregates.team.releases[2];
  const api = getNativeSystemApi(getInstanceSystemId());
  const read = api.executeAggregateQuery({
    ...team,
    aggregateId,
    query: makeQueryDbVersion(publisher).findMany(publisher.models.membership),
  });
  expect(await Effect.runPromise(read)).toEqual([]);
  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(publisher, {
        aggregateId,
        contractName: 'addMembers',
        payload: { suffix: '' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(await Effect.runPromise(read)).toEqual(
    expect.arrayContaining([expect.objectContaining({ userId: 'alice' })]),
  );

  const history = makeRetirementSpec(makeSystemSpec({ system }), [
    ...[1, 3, 7].map(aggregateVersion => ({
      aggregateName: 'organization',
      aggregateVersion,
    })),
    usersV1,
  ]);
  expect(
    await activateReleaseRetirements([usersV3], () => history),
  ).toMatchObject({ _tag: 'Success' });
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(catalog);
      return (await catalog.retireReleases([usersV3])).result;
    })
    .toMatchObject({ _tag: 'Success', success: { status: 'retired' } });
  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(publisher, {
        aggregateId,
        contractName: 'addMembers',
        payload: { suffix: 'later' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(await Effect.runPromise(read)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'mem_alicelater', userId: 'alice' }),
    ]),
  );

  expect(await activateReleaseRetirements([team])).toMatchObject({
    _tag: 'Success',
  });
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(catalog);
      return (await catalog.retireReleases([team])).result;
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [team] },
    });
});
