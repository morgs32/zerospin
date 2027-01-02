import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Resolve physical Durable Object names for alarm inspection. */
import { aggregateActorVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { aggregateVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoName.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { deferAlarm } from '../selection/deferAlarm.ts';

import { system } from './system.ts';

it('rejects physical Actor pages outside the AggregateVersionRepo address before waking either Repo', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await catalog.initialize()).result._tag).toBe('Success');

  const key = {
    systemId: getInstanceSystemId(),
    aggregateName: 'team',
    aggregateVersion: 3,
    aggregateId: 'schedule-page-scope',
  };
  const actorKey = {
    ...key,
    actorName: 'member',
    actorVersion: 3,
    identity: { userId: 'user_bob' },
  };
  const repo = env.AGGREGATE_VERSION_REPO.getByName(
    Effect.runSync(aggregateVersionRepoNameUtils.makeName(key)),
  );
  const actor = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(aggregateActorVersionRepoNameUtils.makeName(actorKey)),
  );

  expect((await repo.activateScheduling([actorKey])).result._tag).toBe(
    'Success',
  );
  const clearAndDefer = async (_: unknown, { storage }: DurableObjectState) => {
    deferAlarm(storage);
    await storage.deleteAlarm();
  };
  await runInDurableObject(repo, clearAndDefer);
  await runInDurableObject(actor, clearAndDefer);

  const readAlarms = () =>
    Promise.all([
      runInDurableObject(repo, (_, { storage }) => storage.getAlarm()),
      runInDurableObject(actor, (_, { storage }) => storage.getAlarm()),
    ]);

  for (const patch of [
    { systemId: 'another-system' },
    { aggregateName: 'another-owner' },
    { aggregateVersion: 4 },
    { aggregateId: 'another-instance' },
  ]) {
    expect(
      (await repo.activateScheduling([actorKey, { ...actorKey, ...patch }]))
        .result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'actor-capability-mismatch' },
    });
    expect(await readAlarms()).toEqual([null, null]);
  }

  expect((await repo.activateScheduling([actorKey])).result._tag).toBe(
    'Success',
  );
  const deadline = Date.UTC(2100, 0);
  expect(await readAlarms()).toEqual([deadline, deadline]);
});
