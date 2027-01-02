import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { afterEach, assert, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Use SystemRepo's actual exact-release access and inspection. */
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { GatewayRequest } from '../../../../packages/system-worker/src/GatewayApi/GatewayRequest.ts';
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { rows } from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { organizationV1 } from './organizationV1.ts';
import { system } from './system.ts';
import { usersV1 } from './usersV1.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('materializes reciprocal Organization directory and Users profile changes without a viewer', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result,
  ).toMatchObject({ _tag: 'Success' });
  for (const aggregateId of ['red', 'blue']) {
    expect(
      (
        await catalog.registerAggregate({
          aggregateName: 'organization',
          aggregateId,
        })
      ).result,
    ).toMatchObject({ _tag: 'Success' });
  }
  expect((await catalog.initialize()).result).toMatchObject({
    _tag: 'Success',
  });
  const systemId = getInstanceSystemId();
  const organization = { aggregateName: 'organization', aggregateVersion: 1 };
  const users = { systemId, serviceName: 'users', serviceVersion: 1 };
  const red = { ...organization, systemId, aggregateId: 'red' };
  const blue = { ...organization, systemId, aggregateId: 'blue' };
  const api = getNativeSystemApi(systemId);
  const usersRepo = await Effect.runPromise(
    getServiceVersionRepo({ key: users }),
  );
  const usersChain = Effect.runSync(getServiceChain({ key: users }));
  const redChain = Effect.runSync(AggregateChain.getRepo({ key: red }));
  const readDirectory = async () => {
    const [organizations, members] = await Promise.all([
      usersRepo.getRepoTableRows({ tableName: 'organization' }),
      usersRepo.getRepoTableRows({ tableName: 'membership' }),
    ]);
    assert(organizations.result._tag === 'Success');
    assert(members.result._tag === 'Success');
    return {
      organizations: organizations.result.success.rows.toSorted((a, b) =>
        String(a.id).localeCompare(String(b.id)),
      ),
      members: members.result.success.rows.toSorted((a, b) =>
        String(a.id).localeCompare(String(b.id)),
      ),
    };
  };

  const directoryStarts = await rows(usersChain, 'selectionAssignments');
  expect(directoryStarts).toHaveLength(2);
  expect(directoryStarts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aggregateId: red.aggregateId,
        inputTag: 'Initial',
      }),
      expect.objectContaining({
        aggregateId: blue.aggregateId,
        inputTag: 'Initial',
      }),
    ]),
  );
  for (const { destinationIndex } of directoryStarts) {
    assert(typeof destinationIndex === 'number');
    expect(
      (await usersRepo.readEvaluatedCommand({ serviceIndex: destinationIndex }))
        .result,
    ).toMatchObject({
      _tag: 'Success',
      success: { commandName: 'startSubscription' },
    });
  }
  const redRepo = await Effect.runPromise(
    getAggregateVersionRepo({ key: red }),
  );
  const starts = await rows(redChain, 'selectionAssignments');
  expect(starts).toMatchObject([{ inputTag: 'Initial' }]);
  const redStart = starts[0]?.destinationIndex;
  assert(typeof redStart === 'number');
  expect(
    (await redRepo.readEvaluatedCommand({ aggregateIndex: redStart })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { commandName: 'startSubscription' },
  });

  for (const userId of ['alice', 'bob']) {
    expect(
      await Effect.runPromise(
        api.executeServiceCommand(usersV1, {
          contractName: 'saveProfile',
          payload: { userId, organizationId: 'unselected', username: userId },
        }),
      ),
    ).toMatchObject({ _tag: 'Success' });
  }

  // Let ServiceChain admit both directory updates while its alarm is held.
  // The first assignment gives Users a fixed replay bound during later writes.
  await runInDurableObject(usersChain, async (_, { storage }) => {
    const future = Date.UTC(2100, 0);
    const setAlarm = storage.setAlarm.bind(storage);
    await setAlarm(future);
    vi.spyOn(storage, 'setAlarm').mockImplementation(() => setAlarm(future));
  });
  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(organizationV1, {
        aggregateId: red.aggregateId,
        contractName: 'changeDirectory',
        payload: { action: 'create', userId: 'alice' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  const directoryUpdates = async () =>
    (await rows(usersChain, 'selectionAssignments')).filter(
      assignment => assignment.inputTag === 'Delta',
    );
  await expect
    .poll(directoryUpdates, { timeout: 10_000 })
    .toMatchObject([
      { aggregateId: red.aggregateId, destinationIndex: expect.any(Number) },
    ]);
  const redIndex = (await directoryUpdates())[0]?.destinationIndex;
  assert(typeof redIndex === 'number');
  expect(await readDirectory()).toEqual({ organizations: [], members: [] });
  expect(
    (await usersRepo.readEvaluatedCommand({ serviceIndex: redIndex })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-committed-result-missing' },
  });

  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(organizationV1, {
        aggregateId: blue.aggregateId,
        contractName: 'changeDirectory',
        payload: { action: 'create', userId: 'alice' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  await expect.poll(directoryUpdates, { timeout: 10_000 }).toMatchObject([
    { aggregateId: red.aggregateId, destinationIndex: redIndex },
    { aggregateId: blue.aggregateId, destinationIndex: expect.any(Number) },
  ]);
  expect((await usersRepo.catchupCommands(redIndex)).result._tag).toBe(
    'Success',
  );
  const timestamps = {
    createdAt: expect.any(Date),
    updatedAt: expect.any(Date),
  };
  const redOrganization = {
    id: 'org_3:red:org_directory',
    name: 'red',
    ...timestamps,
  };
  const redMember = {
    id: 'mem_3:red:mem_alice',
    organizationId: 'red',
    userId: 'alice',
    ...timestamps,
  };
  expect(await readDirectory()).toEqual({
    organizations: [redOrganization],
    members: [redMember],
  });
  expect(
    (await usersRepo.readEvaluatedCommand({ serviceIndex: redIndex })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'applySubscriptionDelta',
      operations: [{ operationName: 'create' }, { operationName: 'create' }],
    },
  });

  await runInDurableObject(usersChain, (_, { storage }) =>
    vi.spyOn(storage, 'setAlarm').mockRestore(),
  );
  expect(await runDurableObjectAlarm(usersChain)).toBe(true);

  // Both source instances used the same two row IDs. The materialized IDs
  // carry the source instance and the private membership note is omitted.
  await expect.poll(readDirectory, { timeout: 10_000 }).toEqual({
    organizations: [
      redOrganization,
      { id: 'org_4:blue:org_directory', name: 'blue', ...timestamps },
    ],
    members: [
      redMember,
      {
        id: 'mem_4:blue:mem_alice',
        organizationId: 'blue',
        userId: 'alice',
        ...timestamps,
      },
    ],
  });

  const blueRepo = await Effect.runPromise(
    getAggregateVersionRepo({ key: blue }),
  );
  const alice = { id: 'pro_alice', username: 'alice' };
  const bob = { id: 'pro_bob', username: 'bob' };
  await expect
    .poll(() => rows(redRepo, 'profile'), { timeout: 10_000 })
    .toEqual([{ ...alice, ...timestamps }]);
  await expect
    .poll(() => rows(blueRepo, 'profile'), { timeout: 10_000 })
    .toEqual([{ ...alice, ...timestamps }]);

  const gateway = new GatewayApi(
    Layer.succeed(GatewayRequest, { signal: undefined }),
  );
  const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
  assert(zerospinSecretKey);
  const redRead = await gateway.getAggregateApi({
    ...organization,
    aggregateId: red.aggregateId,
    zerospinSecretKey,
  });
  const blueRead = await gateway.getAggregateApi({
    ...organization,
    aggregateId: blue.aggregateId,
    zerospinSecretKey,
  });
  expect(await redRead.profiles!('all')).toMatchObject({
    _tag: 'Success',
    success: [alice],
  });
  const beforeAdd = await rows(redChain, 'selectionAssignments');

  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(organizationV1, {
        aggregateId: red.aggregateId,
        contractName: 'changeDirectory',
        payload: {
          action: 'add',
          userId: 'bob',
        },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  await expect
    .poll(() => redRead.profiles!('all'), { timeout: 10_000 })
    .toMatchObject({ _tag: 'Success', success: [alice, bob] });
  expect(await blueRead.profiles!('all')).toMatchObject({
    _tag: 'Success',
    success: [alice],
  });
  const afterAdd = await rows(redChain, 'selectionAssignments');
  expect(afterAdd).toHaveLength(beforeAdd.length + 1);

  expect(
    await Effect.runPromise(
      api.executeSystemAggregateCommand(organizationV1, {
        aggregateId: red.aggregateId,
        contractName: 'changeDirectory',
        payload: {
          action: 'remove',
          userId: 'bob',
        },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  await expect
    .poll(() => redRead.profiles!('all'), { timeout: 10_000 })
    .toMatchObject({ _tag: 'Success', success: [alice] });
  expect(await blueRead.profiles!('all')).toMatchObject({
    _tag: 'Success',
    success: [alice],
  });
  expect(await rows(redChain, 'selectionAssignments')).toHaveLength(
    afterAdd.length + 1,
  );
  expect(await rows(usersRepo, 'profile')).toEqual([
    { ...alice, organizationId: 'unselected', ...timestamps },
    { ...bob, organizationId: 'unselected', ...timestamps },
  ]);
}, 40_000);
