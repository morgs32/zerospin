import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeSystemApi, makeSystem } from '@zerospin/sdk/server';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import { getAggregateVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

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
  const scheduled = async () => {
    const { rows } = await Effect.runPromise(
      readRpcEnvelope(await history.getEvaluatedCommandPage({ afterIndex: 0 })),
    );
    return rows.filter(row => row.origin === 'scheduled');
  };
  for (const userId of ['user_bob', 'user_carol', 'user_dan']) {
    expect((await Effect.runPromise(team.addTeamMember({ userId })))._tag).toBe(
      'Success',
    );
  }
  expect(
    (await Effect.runPromise(team.removeTeamMember({ userId: 'user_dan' })))
      ._tag,
  ).toBe('Success');
  await expect.poll(scheduled, { timeout: 15000 }).toHaveLength(4);
  const rows = await scheduled();
  for (const userId of ['user_bob', 'user_carol', 'user_dan', 'team']) {
    const row = rows.find(
      row => 'schedule' in row && row.schedule.identity.userId === userId,
    );
    expect(row).toMatchObject({
      commandName: 'sendDigest',
      schedule: {
        actorName: userId === 'team' ? 'teamDigest' : 'member',
        sourceIndex: 3,
        key: 'digest',
        identity: { userId },
      },
      outcome: { _tag: userId === 'user_dan' ? 'Failure' : 'Success' },
    });
    expect(row).not.toHaveProperty('sessionId');
    expect(row).not.toHaveProperty('nodeId');
  }
  const deliveries = async () =>
    (await env.BUCKET.list({ prefix: 'team-digest/debounce/' })).objects
      .map(({ key }) => key.split('/').slice(2, 4).join('/'))
      .sort();
  await expect
    .poll(deliveries, { timeout: 10000 })
    .toEqual(['team/3', 'user_bob/3', 'user_carol/3']);
}, 30000);
