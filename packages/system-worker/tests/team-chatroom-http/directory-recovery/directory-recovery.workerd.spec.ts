import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { aggregateChainNameUtils } from '@zerospin/system-worker/AggregateChain/aggregateChainName';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getServiceVersionRepo } from '@zerospin/system-worker/ServiceVersionRepo/getServiceVersionRepo';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runDurableObjectAlarm } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

import {
  decodeSelection,
  deferAlarms,
  evictArmedSource,
  initializeSelectionSystem,
  recordedReply,
  rows,
} from '../selectionRecovery.ts';

import { system } from './system.ts';

afterEach(() => vi.restoreAllMocks());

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
  const directory = async (serviceName: string) => {
    const binding = bindings.find(item => item.serviceName === serviceName)!;
    const subscriber = { systemId, serviceName, serviceVersion: 1 };
    const chain = Effect.runSync(getServiceChain({ key: subscriber }));
    const repo = await Effect.runPromise(
      getServiceVersionRepo({ key: subscriber }),
    );
    return {
      subscription: { subscriber, binding },
      binding,
      assignments: () => rows(chain, 'selectionAssignments'),
      invitations: () => rows(repo, 'teamInvitation'),
      async command(serviceIndex: number) {
        const { result } = await chain.getServiceCommand({ serviceIndex });
        if (result._tag === 'Failure') {
          expect.fail(JSON.stringify(result.failure));
        }
        const command = result.success;
        return (
          command && { ...command, payload: decodeSelection(command.payload) }
        );
      },
    };
  };
  const users = await directory('users');
  const search = await directory('search');
  const source = Effect.runSync(AggregateVersionRepo.getRepo({ key }));
  const subscriptions = () => rows(source, 'subscriptions');

  // Lose the empty initial reply after an eviction immediately following enrollment.
  await deferAlarms(source);
  expect(
    (await source.subscribeSelection(users.subscription)).result._tag,
  ).toBe('Success');
  expect(await subscriptions()).toMatchObject([
    { ...users.binding, enrolledAt: 0, acknowledgedIndex: null },
  ]);
  expect(await users.assignments()).toEqual([]);

  await env.BUCKET.put('users/acme/Initial/0/lose', '');
  await evictArmedSource(source);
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
  await evictArmedSource(source);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect
    .poll(subscriptions)
    .toMatchObject([{ ...users.binding, acknowledgedIndex: 0 }]);
  expect(await users.assignments()).toEqual(empty);

  const succeeded = { result: { _tag: 'Success' } };
  await expect
    .poll(() => users.command(1))
    .toMatchObject({
      id: empty[0]!.id,
      serviceIndex: 1,
      outcome: succeeded,
      origin: 'selection',
      payload: {
        binding: users.binding,
        input: {
          _tag: 'Initial',
          sourceIndex: 0,
          changes: { upserted: [], deleted: [] },
        },
      },
    });

  // Only the invitation changes the directory. Interrupt after its commit at 42.
  const teamChain = env.AGGREGATE_CHAIN.getByName(
    Effect.runSync(aggregateChainNameUtils.makeName(key)),
  );
  const owner = {
    ...team,
    origin: 'system',
    kind: 'actor',
    actorName: 'system',
    actorVersion: 2,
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
    kind: 'actor',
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

  await evictArmedSource(source);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect
    .poll(subscriptions)
    .toMatchObject([{ ...users.binding, acknowledgedIndex: 42 }]);
  expect(await rows(source, 'pendingChanges')).toEqual([]);
  const pending = {
    aggregateId: 'acme',
    resourceId: 'inv_acme',
    status: 'pending',
  };
  await expect.poll(users.invitations).toMatchObject([pending]);
  await expect
    .poll(() => users.command(2))
    .toMatchObject({
      serviceIndex: 2,
      outcome: succeeded,
      payload: {
        binding: users.binding,
        input: {
          _tag: 'Delta',
          sourceIndex: 42,
          previousSourceIndex: 0,
          changes: {
            upserted: [{ id: 'inv_acme', status: 'pending' }],
            deleted: [],
          },
        },
      },
    });

  // Search enrolls on a dormant directory. Withhold its reply while Users advances to 43.
  const initial = 'search/acme/Initial/42';
  await env.BUCKET.put(initial + '/hold', '');
  await env.BUCKET.put(initial + '/lose', '');
  expect(
    (await source.subscribeSelection(search.subscription)).result._tag,
  ).toBe('Success');
  await evictArmedSource(source);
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
    await expect
      .poll(users.invitations)
      .toMatchObject([{ ...pending, status: 'revoked' }]);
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
      outcome: succeeded,
      payload: {
        binding: search.binding,
        input: {
          _tag: 'Initial',
          sourceIndex: 42,
          changes: {
            upserted: [
              { id: 'inv_acme', status: 'pending', targetUserId: 'user_bob' },
            ],
            deleted: [],
          },
        },
      },
    });
  const first = await search.command(1);
  const pendingChanges = await rows(source, 'pendingChanges');
  expect(pendingChanges).toMatchObject([
    { sourceIndex: 43, previousSourceIndex: 42 },
  ]);

  // The retry offers 43 but the original 42 wins. Lose the subsequent delta reply too.
  const delta = 'search/acme/Delta/43';
  await env.BUCKET.put(delta + '/lose', '');
  await evictArmedSource(source);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect.poll(() => env.BUCKET.head(delta + '/lose')).toBeNull();
  expect(await recordedReply('search/acme/Initial/43/replied')).toMatchObject({
    input: { sourceIndex: 43, changes: { upserted: [{ status: 'revoked' }] } },
    assignment: { sourceIndex: 42, destinationIndex: 1, id: first!.id },
  });
  expect(await subscriptions()).toMatchObject([
    { ...users.binding, acknowledgedIndex: 43 },
    { ...search.binding, enrolledAt: 42, acknowledgedIndex: 42 },
  ]);
  expect(await rows(source, 'pendingChanges')).toEqual(pendingChanges);
  const assignments = await search.assignments();
  expect(assignments).toMatchObject([
    ...firstAssignment,
    { ...search.binding, sourceIndex: 43, destinationIndex: 2 },
  ]);
  await expect
    .poll(() => users.command(3))
    .toMatchObject({
      serviceIndex: 3,
      outcome: succeeded,
      payload: {
        binding: users.binding,
        input: {
          _tag: 'Delta',
          sourceIndex: 43,
          previousSourceIndex: 42,
          changes: {
            upserted: [{ id: 'inv_acme', status: 'revoked' }],
            deleted: [],
          },
        },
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
      outcome: succeeded,
      payload: { binding: search.binding, input: usersDelta!.payload.input },
    });
  const second = await search.command(2);
  expect(second!.payload.input).toEqual(usersDelta!.payload.input);
  await evictArmedSource(source);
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
  expect(await search.invitations()).toMatchObject([
    { ...pending, status: 'revoked' },
  ]);
}, 30_000);
