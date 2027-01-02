import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import * as Effect from 'effect/Effect';
import { assert, expect, it } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Check the publisher's durable bound and use the real readiness verifier. */
import { readSelectionReadinessBound } from '../../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { subscribeAggregateSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import { verifyAggregateSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/verifySelectionOutcomes.ts';
import {
  initializeSelectionSystem,
  rows,
} from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { system } from './system.ts';

it('freezes independent obligations at 5 and 9 for two subscribers to one Team selection', async () => {
  const spec = await initializeSelectionSystem(system);
  const systemId = getInstanceSystemId();
  const team = {
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'acme',
  };
  const key = { systemId, ...team };
  const source = Effect.runSync(AggregateChain.getRepo({ key }));
  const publisher = Effect.runSync(AggregateVersionRepo.getRepo({ key }));
  const bindings = getAggregateSelectionSubscriptions(spec, key);
  const users = bindings.find(binding => binding.serviceName === 'users');
  const search = bindings.find(binding => binding.serviceName === 'search');
  assert(users && search);
  const usersChain = Effect.runSync(
    getServiceChain({ key: { systemId, serviceName: 'users' } }),
  );
  const searchChain = Effect.runSync(
    getServiceChain({ key: { systemId, serviceName: 'search' } }),
  );
  const zero = await Effect.runPromise(
    subscribeAggregateSelection({
      binding: users,
      authorize: () => Effect.void,
      initializationId: 'zero',
    }),
  );
  expect(await Effect.runPromise(zero.catchup)).toBe(0);
  await Effect.runPromise(
    verifyAggregateSelection({ binding: users, through: 0 }),
  );

  const direct = { ...team, origin: 'direct', contractVersion: 1 } as const;
  const userId = 'user_alice';
  const admin = {
    ...direct,
    actorName: 'admin',
    actorVersion: 1,
    claims: { identity: { userId } },
  } as const;
  const invitation = { invitationId: 'inv_acme', requestedByUserId: userId };
  const succeeded = { _tag: 'Success', success: { _tag: 'Success' } };
  for (const memberId of [userId, 'user_alpha', 'user_beta']) {
    expect(
      (
        await source.executeDirectCommand({
          command: {
            ...direct,
            commandName: 'addTeamMember',
            payload: JSON.stringify({ userId: memberId }),
          },
        })
      ).result,
    ).toMatchObject(succeeded);
  }
  expect(
    (
      await source.executeDirectCommand({
        command: {
          ...direct,
          commandName: 'setTeamAdmin',
          payload: JSON.stringify({ userId, admin: true }),
        },
      })
    ).result,
  ).toMatchObject(succeeded);
  expect(
    (
      await source.executeDirectCommand({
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
      })
    ).result,
  ).toMatchObject(succeeded);
  for (const memberId of [
    'user_six',
    'user_seven',
    'user_eight',
    'user_nine',
  ]) {
    expect(
      (
        await source.executeDirectCommand({
          command: {
            ...direct,
            commandName: 'addTeamMember',
            payload: JSON.stringify({ userId: memberId }),
          },
        })
      ).result,
    ).toMatchObject(succeeded);
  }

  const initializationId = 'paired-sparse';
  const captured = [users, search].map(binding =>
    subscribeAggregateSelection({
      binding,
      authorize: () => Effect.void,
      initializationId,
    }),
  );
  const [usersWait, searchWait] = await Effect.runPromise(Effect.all(captured));
  assert(usersWait && searchWait);
  const readBounds = () =>
    runInDurableObject(publisher, (_, { storage: { kv } }) =>
      [users, search].map(binding =>
        readSelectionReadinessBound(binding, {
          kv,
          initializationId,
          publisherVersion: binding.aggregateVersion,
        }),
      ),
    );
  const bounds = [
    { materializedThrough: 9, selectedThrough: 5 },
    { materializedThrough: 9, selectedThrough: 9 },
  ];
  expect(await rows(publisher, 'selections')).toMatchObject([
    { serviceName: 'users', tip: 5 },
    { serviceName: 'search', tip: 0 },
  ]);
  expect(await readBounds()).toMatchObject(bounds);
  expect(await Effect.runPromise(usersWait.catchup)).toBe(5);
  expect(await Effect.runPromise(searchWait.catchup)).toBe(9);

  for (const memberId of ['user_ten', 'user_eleven']) {
    expect(
      (
        await source.executeDirectCommand({
          command: {
            ...direct,
            commandName: 'addTeamMember',
            payload: JSON.stringify({ userId: memberId }),
          },
        })
      ).result,
    ).toMatchObject(succeeded);
  }
  expect(
    (
      await source.executeDirectCommand({
        command: {
          ...admin,
          commandName: 'revokeInvitation',
          payload: JSON.stringify(invitation),
        },
      })
    ).result,
  ).toMatchObject(succeeded);

  await evictDurableObject(publisher);
  const usersRetry = await Effect.runPromise(
    subscribeAggregateSelection({
      binding: users,
      authorize: () => Effect.void,
      initializationId,
    }),
  );
  const searchRetry = await Effect.runPromise(
    subscribeAggregateSelection({
      binding: search,
      authorize: () => Effect.void,
      initializationId,
    }),
  );
  expect(await readBounds()).toMatchObject(bounds);
  expect(await Effect.runPromise(usersRetry.catchup)).toBe(5);
  expect(await Effect.runPromise(searchRetry.catchup)).toBe(9);
  await Effect.runPromise(
    verifyAggregateSelection({ binding: users, through: 5 }),
  );
  await Effect.runPromise(
    verifyAggregateSelection({ binding: search, through: 9 }),
  );
  for (const binding of [users, search]) {
    const latest = await Effect.runPromise(
      subscribeAggregateSelection({ binding, authorize: () => Effect.void }),
    );
    expect(await Effect.runPromise(latest.catchup)).toBe(12);
    await Effect.runPromise(verifyAggregateSelection({ binding, through: 12 }));
  }
  expect(
    (await rows(usersChain, 'selectionAssignments')).map(
      row => row.sourceIndex,
    ),
  ).toEqual([0, 5, 12]);
  expect(
    (await rows(searchChain, 'selectionAssignments')).map(
      row => row.sourceIndex,
    ),
  ).toEqual([9, 12]);
  expect(
    (await usersChain.getServiceCommand({ serviceIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { sourceIndex: 12, payload: { previousSourceIndex: 5 } },
  });
  expect(
    (await searchChain.getServiceCommand({ serviceIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { sourceIndex: 12, payload: { previousSourceIndex: 9 } },
  });
  expect(await rows(publisher, 'pendingChanges')).toEqual([]);
}, 20_000);
