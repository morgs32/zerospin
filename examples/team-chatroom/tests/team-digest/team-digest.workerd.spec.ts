import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeSystemApi, makeSystem } from '@zerospin/sdk/server';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import {
  getAggregateVersionChain,
  getAggregateActorVersionRepo,
} from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { AggregateChain } from '../../../../packages/system-worker/src/AggregateChain/AggregateChain.ts';
/* oxlint-disable eslint/no-restricted-imports -- Inject the acknowledgement failure in the real system Worker. */
import { aggregateChainNameUtils } from '../../../../packages/system-worker/src/AggregateChain/aggregateChainName.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { system } from './system.ts';

it('requires an eligible dispatcher for every scheduling Actor', () => {
  for (const scheduleDispatchers of [
    { teamDigest: 3 },
    { member: 2, teamDigest: 3 },
    { member: 3, teamDigest: 3, admin: 3 },
  ]) {
    expect(() =>
      makeSystem({
        ...system,
        aggregates: {
          ...system.aggregates,
          team: {
            releases: system.aggregates.team.releases,
            scheduleDispatchers,
          },
        },
      }),
    ).toThrow(/Schedule dispatcher/);
  }
});

it('debounces independently without Sessions and refuses a revoked member at execution', async () => {
  using _fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const systemId = getInstanceSystemId();
  const api = getNativeSystemApi(systemId);
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
  const secretKey = env.ZEROSPIN_SECRET_KEY;
  if (!secretKey) throw new Error('Missing fixture secret');
  const aggregateId = 'debounce';
  const team = makeSystemApi({
    url: 'https://api.team-chatroom.zerospin.localhost',
    secretKey,
  }).getAggregateApi(system.aggregates.team.releases[3], aggregateId);
  const history = await Effect.runPromise(
    getAggregateVersionChain({
      key: {
        systemId,
        aggregateId,
        aggregateName: 'team',
        aggregateVersion: 3,
      },
    }),
  );
  const successor = await Effect.runPromise(
    getAggregateVersionChain({
      key: {
        systemId,
        aggregateId,
        aggregateName: 'team',
        aggregateVersion: 4,
      },
    }),
  );
  const scheduled = async (chain = history) => {
    const { rows } = await Effect.runPromise(
      readRpcEnvelope(await chain.getEvaluatedCommandPage({ afterIndex: 0 })),
    );
    return rows.filter(row => row.origin === 'scheduled');
  };
  const admit = AggregateChain.prototype.admitScheduledAggregateCommand;
  const staged = new Set<unknown>();
  let release = false;
  let lost = false;
  using attempts = vi
    .spyOn(AggregateChain.prototype, 'admitScheduledAggregateCommand')
    .mockImplementation(async function (this: AggregateChain, input) {
      staged.add(input.schedule.identity.userId);
      if (!release) throw new Error('Pause before admission');
      const result = await admit.call(this, input);
      if (
        !lost &&
        input.schedule.identity.userId === 'user_bob' &&
        result.result._tag === 'Success'
      ) {
        lost = true;
        throw new Error('Discard the committed admission reply');
      }
      return result;
    });
  for (const userId of ['user_bob', 'user_carol', 'user_dan']) {
    expect((await Effect.runPromise(team.addTeamMember({ userId })))._tag).toBe(
      'Success',
    );
  }
  expect(
    (
      await Effect.runPromise(
        team.setTeamAdmin({ userId: 'user_bob', admin: true }),
      )
    )._tag,
  ).toBe('Success');
  await expect.poll(() => staged.size, { timeout: 15000 }).toBe(4);
  expect(
    (await Effect.runPromise(team.removeTeamMember({ userId: 'user_dan' })))
      ._tag,
  ).toBe('Success');
  release = true;
  await expect.poll(() => scheduled(), { timeout: 15000 }).toHaveLength(4);
  expect(lost).toBe(true);
  expect(
    attempts.mock.calls.every(([input]) => input.aggregateVersion === 3),
  ).toBe(true);
  const rows = await scheduled();
  for (const userId of ['user_bob', 'user_carol', 'user_dan', 'team']) {
    const row = rows.find(
      row => 'schedule' in row && row.schedule.identity.userId === userId,
    );
    expect(row).toMatchObject({
      commandName: 'sendDigest',
      actorAccess: {
        _tag: userId === 'user_dan' ? 'ActorAccessDenied' : 'Authorized',
      },
      schedule: {
        actorName: userId === 'team' ? 'teamDigest' : 'member',
        sourceIndex: 4,
        key: 'digest',
        identity: { userId },
      },
      outcome:
        userId === 'user_dan'
          ? { _tag: 'Failure', failure: { code: 'actor-access-denied' } }
          : { _tag: 'Success' },
    });
    expect(row).not.toHaveProperty('sessionId');
    expect(row).not.toHaveProperty('nodeId');
  }
  const observed = (commands: typeof rows) =>
    commands.map(({ id, outcome, payload }) => ({
      id,
      outcome: outcome._tag,
      payload,
    }));
  await expect
    .poll(async () => observed(await scheduled(successor)), { timeout: 15000 })
    .toEqual(observed(rows));
  const bob = await Effect.runPromise(
    getAggregateActorVersionRepo({
      key: {
        systemId,
        aggregateName: 'team',
        aggregateId,
        aggregateVersion: 4,
        actorName: 'member',
        actorVersion: 3,
        identity: { userId: 'user_bob' },
      },
    }),
  );
  const timers = async () =>
    (
      await Effect.runPromise(
        readRpcEnvelope(
          await bob.getRepoTableRows({ tableName: 'actorSchedules' }),
        ),
      )
    ).rows;
  await expect
    .poll(timers, { timeout: 8000 })
    .toMatchObject([{ key: 'digest', sourceIndex: 5, offered: false }]);
  const catalog = env.SYSTEM_REPO.getByName('system');
  const handoff = makeSystem({
    ...system,
    aggregates: {
      ...system.aggregates,
      team: {
        ...system.aggregates.team,
        scheduleDispatchers: { member: 4, teamDigest: 4 },
      },
    },
  });
  expect(
    (
      await catalog.registerSystemSpec({
        spec: makeSystemSpec({ system: handoff }),
      })
    ).result,
  ).toMatchObject({ _tag: 'Success' });
  const offer = attempts.mock.calls.find(
    ([input]) => input.schedule.identity.userId === 'user_bob',
  )?.[0];
  if (!offer) throw new Error('Missing Bob admission');
  const chain = env.AGGREGATE_CHAIN.getByName(
    Effect.runSync(
      aggregateChainNameUtils.makeName({
        systemId,
        aggregateId,
        aggregateName: 'team',
      }),
    ),
  );
  const original = rows.find(
    row => 'schedule' in row && row.schedule.identity.userId === 'user_bob',
  );
  expect(
    (
      await chain.admitScheduledAggregateCommand({
        ...offer,
        aggregateVersion: 4,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: original?.id, aggregateIndex: original?.aggregateIndex },
  });
  expect(await timers()).toMatchObject([
    { key: 'digest', sourceIndex: 5, offered: false },
  ]);
  const deliveries = async () =>
    (await env.BUCKET.list({ prefix: 'team-digest/debounce/' })).objects
      .map(({ key }) => key.split('/').slice(2, 4).join('/'))
      .sort();
  await expect
    .poll(deliveries, { timeout: 10000 })
    .toEqual(['team/4', 'user_bob/4', 'user_carol/4']);
}, 50000);
