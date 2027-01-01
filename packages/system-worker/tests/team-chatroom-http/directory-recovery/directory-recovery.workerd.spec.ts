import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { whereSource } from '@zerospin/sdk';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runDurableObjectAlarm } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Read the same model in Team and its subscribers.
import { teamInvitationV1 } from '../../../../../examples/team-chatroom/src/zerospin/models/teamInvitationV1.ts';
import {
  deferAlarms,
  deferredAlarm,
  evictArmedSource,
  initializeSelectionSystem,
  recordedReply,
  rows,
} from '../selectionRecovery.ts';

import { system } from './system.ts';

afterEach(() => vi.restoreAllMocks());

it.each([
  'getAggregateSelectionAssignments',
  'admitAggregateSelection',
] as const)(
  'ServiceChain.%s refuses a copied Users binding without registering Search',
  async method => {
    const spec = makeSystemSpec({ system });
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const systemId = getInstanceSystemId();
    const source = {
      systemId,
      aggregateName: 'team',
      aggregateVersion: 2,
      aggregateId: 'acme',
    };
    const binding = getAggregateSelectionSubscriptions(spec, source).find(
      item => item.serviceName === 'users',
    )!;
    const chain = Effect.runSync(
      getServiceChain({ key: { systemId, serviceName: 'search' } }),
    );
    const { result } =
      method === 'getAggregateSelectionAssignments'
        ? await chain.getAggregateSelectionAssignments({
            source,
            binding,
            through: 0,
          })
        : await chain.admitAggregateSelection({
            source,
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
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'selection-binding-mismatch' },
    });
    expect(result).not.toHaveProperty('success');
    expect(
      (await catalog.getRepoRegistrations({ repoType: 'ServiceChain' })).result,
    ).toEqual({
      _tag: 'Success',
      success: [],
    });
  },
);

/*
 * 1. Enroll Users and lose the initial reply at zero across eviction.
 * 2. Interrupt Acme after the invitation commits at 42, before delivery.
 * 3. Hold Search’s initial reply at 42 while Users advances to 43.
 * 4. Retry Search’s initialization with 43 and lose the delta reply.
 * 5. Recover the delta and release the shared pending change.
 */
it('recovers Acme’s directory for Users while Search stalls and loses its replies', async () => {
  const spec = await initializeSelectionSystem(system);
  const systemId = getInstanceSystemId();
  const team = {
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'acme',
  };
  const key = { systemId, ...team };
  const bindings = getAggregateSelectionSubscriptions(spec, key);
  const api = getNativeSystemApi(systemId);
  const directory = (serviceName: 'users' | 'search') => {
    const binding = bindings.find(item => item.serviceName === serviceName)!;
    const subscriber = { systemId, serviceName, serviceVersion: 1 };
    const chain = Effect.runSync(getServiceChain({ key: subscriber }));
    const release = system.services[serviceName].releases[1];
    const db = makeQueryDbVersion(release);
    const offers = api.executeServiceQuery({
      serviceName,
      serviceVersion: 1,
      query: db.findMany(teamInvitationV1, {
        where: whereSource(teamInvitationV1, {
          aggregateId: team.aggregateId,
          id: 'inv_acme',
        }),
      }),
    });
    return {
      subscription: { subscriber, binding },
      binding,
      assignments: () => rows(chain, 'selectionAssignments'),
      invitations: () => Effect.runPromise(offers),
      async command(serviceIndex: number) {
        const { result } = await chain.getServiceCommand({ serviceIndex });
        if (result._tag === 'Failure') {
          expect.fail(JSON.stringify(result.failure));
        }
        const command = result.success;
        if (command) {
          expect(command).not.toHaveProperty('outcome');
          expect(command).not.toHaveProperty('serviceVersion');
        }
        return command;
      },
    };
  };
  const users = directory('users');
  const search = directory('search');
  const source = Effect.runSync(AggregateVersionRepo.getRepo({ key }));
  const subscriptions = () => rows(source, 'subscriptions');

  // 1 — The alarm must resend the empty selection and recover the same assignment.
  const armed = { before: deferredAlarm, after: deferredAlarm };
  await deferAlarms(source);
  expect(
    (await source.subscribeSelection(users.subscription)).result._tag,
  ).toBe('Success');
  expect(await subscriptions()).toMatchObject([
    { ...users.binding, enrolledAt: 0, acknowledgedIndex: null },
  ]);
  expect(await users.assignments()).toEqual([]);

  await env.BUCKET.put('users/acme/Initial/0/lose', '');
  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect
    .poll(users.assignments)
    .toMatchObject([{ ...users.binding, sourceIndex: 0, destinationIndex: 1 }]);
  await expect
    .poll(() => env.BUCKET.head('users/acme/Initial/0/lose'))
    .toBeNull();
  expect(await subscriptions()).toMatchObject([
    { ...users.binding, acknowledgedIndex: null },
  ]);
  const empty = await users.assignments();
  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect
    .poll(subscriptions)
    .toMatchObject([{ ...users.binding, acknowledgedIndex: 0 }]);
  expect(await recordedReply('users/acme/Initial/0/replied')).toEqual(
    await recordedReply('users/acme/Initial/0/admitted'),
  );
  expect(await users.assignments()).toEqual(empty);

  const succeeded = { _tag: 'Success' };
  await expect
    .poll(() => users.command(1))
    .toMatchObject({
      id: empty[0]!.id,
      serviceIndex: 1,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: users.binding.aggregateName,
      publisherVersion: users.binding.aggregateVersion,
      commandName: 'startSubscription',
      sourceIndex: 0,
      payload: {
        subscription: users.binding.namespace,
        sourceAggregateId: users.binding.aggregateId,
        rows: [],
      },
    });

  // 2 — Only the invitation changes the directory. Evict Acme before the alarm runs.
  const teamChain = Effect.runSync(AggregateChain.getRepo({ key }));
  const owner = {
    ...team,
    origin: 'direct',
    contractVersion: 1,
  } as const;
  const userId = 'user_alice';
  for (let aggregateIndex = 1; aggregateIndex <= 40; aggregateIndex++) {
    const admission = await teamChain.admitDirectCommand({
      command: {
        ...owner,
        commandName: 'addTeamMember',
        payload: JSON.stringify({ userId }),
      },
    });
    expect(admission.result).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex },
    });
  }
  const granted = await teamChain.executeDirectCommand({
    command: {
      ...owner,
      commandName: 'setTeamAdmin',
      payload: JSON.stringify({ userId, admin: true }),
    },
  });
  expect(granted.result).toMatchObject({ _tag: 'Success', success: succeeded });
  const admin = {
    ...team,
    origin: 'direct',
    actorName: 'admin',
    actorVersion: 1,
    contractVersion: 1,
    claims: { identity: { userId }, claims: {} },
  } as const;
  const invitation = { invitationId: 'inv_acme', requestedByUserId: userId };
  const offered = await teamChain.executeDirectCommand({
    command: {
      ...admin,
      commandName: 'inviteMember',
      payload: JSON.stringify({
        ...invitation,
        targetEmail: null,
        targetUserId: 'user_bob',
        role: 'member',
      }),
    },
  });
  expect(offered.result).toMatchObject({ _tag: 'Success', success: succeeded });
  expect(await rows(source, 'pendingChanges')).toMatchObject([
    { sourceIndex: 42, previousSourceIndex: 0 },
  ]);
  expect(await users.assignments()).toEqual(empty);

  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect
    .poll(subscriptions)
    .toMatchObject([{ ...users.binding, acknowledgedIndex: 42 }]);
  expect(await rows(source, 'pendingChanges')).toEqual([]);
  const pending = {
    aggregateId: 'acme',
    resource: {
      id: 'inv_acme',
      requestedByUserId: userId,
      status: 'pending',
      respondedByUserId: null,
    },
  };
  const revokedInvitation = {
    ...pending,
    resource: { ...pending.resource, status: 'revoked' },
  };
  await expect.poll(users.invitations).toMatchObject([pending]);
  await expect
    .poll(() => users.command(2))
    .toMatchObject({
      serviceIndex: 2,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: users.binding.aggregateName,
      publisherVersion: users.binding.aggregateVersion,
      commandName: 'applySubscriptionDelta',
      sourceIndex: 42,
      payload: {
        subscription: users.binding.namespace,
        sourceAggregateId: users.binding.aggregateId,
        previousSourceIndex: 0,
        upserted: [{ id: 'inv_acme', status: 'pending' }],
        deleted: [],
      },
    });

  // 3 — Search enrolls on a dormant directory. Its stalled reply cannot block Users.
  const initial = 'search/acme/Initial/42';
  await env.BUCKET.put(initial + '/hold', '');
  await env.BUCKET.put(initial + '/lose', '');
  expect(
    (await source.subscribeSelection(search.subscription)).result._tag,
  ).toBe('Success');
  expect(await evictArmedSource(source)).toEqual(armed);
  try {
    expect(await runDurableObjectAlarm(source)).toBe(true);
    await expect
      .poll(() => env.BUCKET.head(initial + '/admitted'))
      .not.toBeNull();
    await expect.poll(search.invitations).toMatchObject([pending]);
    const revoked = await teamChain.executeDirectCommand({
      command: {
        ...admin,
        commandName: 'revokeInvitation',
        payload: JSON.stringify(invitation),
      },
    });
    expect(revoked.result).toMatchObject({
      _tag: 'Success',
      success: succeeded,
    });
    expect(await runDurableObjectAlarm(source)).toBe(true);
    await expect.poll(subscriptions).toMatchObject([
      { ...users.binding, acknowledgedIndex: 43 },
      { ...search.binding, enrolledAt: 42, acknowledgedIndex: null },
    ]);
    await expect.poll(users.invitations).toMatchObject([revokedInvitation]);
    expect(await search.invitations()).toMatchObject([pending]);
  } finally {
    await env.BUCKET.delete(initial + '/hold');
  }
  await expect.poll(() => env.BUCKET.head(initial + '/lose')).toBeNull();
  const firstAssignment = await search.assignments();
  expect(firstAssignment).toMatchObject([
    { ...search.binding, sourceIndex: 42, destinationIndex: 1 },
  ]);
  await expect
    .poll(() => search.command(1))
    .toMatchObject({
      id: firstAssignment[0]!.id,
      serviceIndex: 1,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: search.binding.aggregateName,
      publisherVersion: search.binding.aggregateVersion,
      commandName: 'startSubscription',
      sourceIndex: 42,
      payload: {
        subscription: search.binding.namespace,
        sourceAggregateId: search.binding.aggregateId,
        rows: [{ id: 'inv_acme', status: 'pending', targetUserId: 'user_bob' }],
      },
    });
  const first = await search.command(1);
  const pendingChanges = await rows(source, 'pendingChanges');
  expect(pendingChanges).toMatchObject([
    { sourceIndex: 43, previousSourceIndex: 42 },
  ]);

  // 4 — Search keeps its assignment at 42. The unacknowledged delta must survive.
  const delta = 'search/acme/Delta/43';
  await env.BUCKET.put(delta + '/lose', '');
  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect.poll(() => env.BUCKET.head(delta + '/lose')).toBeNull();
  expect(await recordedReply('search/acme/Initial/42/replied')).toMatchObject({
    input: { sourceIndex: 42, changes: { upserted: [{ status: 'pending' }] } },
    assignment: {
      sourceIndex: 42,
      destinationIndex: 1,
      id: first!.id,
    },
  });
  expect(await subscriptions()).toMatchObject([
    { ...users.binding, acknowledgedIndex: 43 },
    { ...search.binding, enrolledAt: 42, acknowledgedIndex: 42 },
  ]);
  expect(await rows(source, 'pendingChanges')).toEqual(pendingChanges);
  expect(await search.invitations()).toMatchObject([revokedInvitation]);
  const assignments = await search.assignments();
  expect(assignments).toMatchObject([
    ...firstAssignment,
    { ...search.binding, sourceIndex: 43, destinationIndex: 2 },
  ]);
  await expect
    .poll(() => users.command(3))
    .toMatchObject({
      serviceIndex: 3,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: users.binding.aggregateName,
      publisherVersion: users.binding.aggregateVersion,
      commandName: 'applySubscriptionDelta',
      sourceIndex: 43,
      payload: {
        subscription: users.binding.namespace,
        sourceAggregateId: users.binding.aggregateId,
        previousSourceIndex: 42,
        upserted: [{ id: 'inv_acme', status: 'revoked' }],
        deleted: [],
      },
    });
  const usersDelta = await users.command(3);
  expect(await users.assignments()).toMatchObject([
    ...empty,
    { ...users.binding, sourceIndex: 42, destinationIndex: 2 },
    {
      ...users.binding,
      sourceIndex: 43,
      destinationIndex: 3,
      id: usersDelta!.id,
    },
  ]);
  await expect
    .poll(() => search.command(2))
    .toMatchObject({
      id: assignments[1]!.id,
      serviceIndex: 2,
      origin: 'subscription',
      commandName: 'applySubscriptionDelta',
      sourceIndex: 43,
      payload: usersDelta!.payload,
    });
  const second = await search.command(2);
  expect(second!.payload).toEqual(usersDelta!.payload);

  // 5 — Only Search still needs to acknowledge 43. Neither ServiceChain appends again.
  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect.poll(subscriptions).toMatchObject([
    { ...users.binding, acknowledgedIndex: 43 },
    { ...search.binding, acknowledgedIndex: 43 },
  ]);
  expect(await rows(source, 'pendingChanges')).toEqual([]);
  expect(await recordedReply(delta + '/replied')).toEqual(
    await recordedReply(delta + '/admitted'),
  );
  expect(await search.assignments()).toEqual(assignments);
  expect(await search.command(1)).toEqual(first);
  expect(await search.command(2)).toEqual(second);
  expect(await search.command(3)).toBeNull();
  expect(await users.command(4)).toBeNull();
  expect(await search.invitations()).toMatchObject([revokedInvitation]);
}, 30_000);
