import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeSystemApi } from '@zerospin/sdk/server';
import type { AggregateActorVersionRepo } from '@zerospin/system-worker/AggregateActorVersionRepo/AggregateActorVersionRepo';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import { getAggregateVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { beforeAll, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Use the real Worker Session and the test-only Actor Repo binding. */
import { aggregateActorVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateApi } from '../../../../packages/system-worker/src/AggregateApi/AggregateApi.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { system } from '../../src/zerospin/system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      TEAM_MEMBER_ACTOR_REPO: DurableObjectNamespace<AggregateActorVersionRepo>;
      TEST_CLERK_SESSIONS: { alice: string; bob: string; expired: string };
    }
  }
}

const { 1: teamV1, 2: teamV2 } = system.aggregates.team.releases;
const member = teamV2.actors.member;
const owner = {
  aggregateName: teamV2.name,
  aggregateVersion: teamV2.version,
  actorName: member.name,
  actorVersion: member.version,
};

const { ZEROSPIN_SECRET_KEY: secretKey } = env;
if (!secretKey) throw new Error('Fixture Instance secret is missing');
const instance = makeSystemApi({
  url: 'https://api.team-chatroom.zerospin.localhost',
  secretKey,
});

const api = getNativeSystemApi(getInstanceSystemId());

beforeAll(async () => {
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
});

it('activates one ordered Member feed before the first Session and resumes after withdrawal', async () => {
  using _fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const aggregateId = 'member-activation';
  const key = { systemId: getInstanceSystemId(), ...owner, aggregateId };
  const userId = 'user_bob';
  const actorName = Effect.runSync(
    aggregateActorVersionRepoNameUtils.makeName({
      ...key,
      identity: { userId },
    }),
  );
  const actor = env.TEAM_MEMBER_ACTOR_REPO.getByName(actorName);
  expect((await actor.setMembershipDemand(true, -1)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'actor-membership-demand-invalid' },
  });
  expect((await actor.setSessionDemand('', true)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'actor-session-demand-invalid' },
  });
  const registrations = await Effect.runPromise(
    api.getRepoRegistrations({
      repoType: 'AggregateActorVersionRepo',
    }),
  );
  expect(registrations.map(row => row.repoName)).not.toContain(actorName);
  const history = await Effect.runPromise(getAggregateVersionChain({ key }));
  const team = instance.getAggregateApi(teamV2, aggregateId);
  const subscribers = async () => {
    const result = await history.getRepoTableRows({
      tableName: 'actorVersionRepoFanoutSubscribers',
    });
    return (await Effect.runPromise(readRpcEnvelope(result))).rows;
  };
  const subscriber = (userId: string, acknowledgedAggregateIndex: number) => ({
    actorName: 'member',
    identityKey: JSON.stringify({ userId }),
    acknowledgedAggregateIndex,
  });
  const materializationHead = async () => {
    const result = await actor.getRepoTableRows({
      tableName: 'materializationHead',
    });
    return Schema.decodeUnknownSync(
      Schema.Struct({ rows: Schema.Array(Schema.Unknown) }),
    )(await Effect.runPromise(readRpcEnvelope(result))).rows;
  };

  for (let index = 1; index <= 2; index++) {
    expect((await Effect.runPromise(team.addTeamMember({ userId })))._tag).toBe(
      'Success',
    );
    await expect
      .poll(subscribers, { timeout: 8000 })
      .toEqual([subscriber(userId, index)]);
  }
  const otherId = 'another-member-activation';
  expect(
    (
      await Effect.runPromise(
        instance.getAggregateApi(teamV2, otherId).addTeamMember({ userId }),
      )
    )._tag,
  ).toBe('Success');
  const other = await Effect.runPromise(
    getAggregateVersionChain({ key: { ...key, aggregateId: otherId } }),
  );
  await expect
    .poll(
      () =>
        other.getRepoTableRows({
          tableName: 'actorVersionRepoFanoutSubscribers',
        }),
      { timeout: 8000 },
    )
    .toMatchObject({
      result: { _tag: 'Success', success: { rows: [subscriber(userId, 1)] } },
    });
  expect(
    (
      await Effect.runPromise(
        instance.getAggregateApi(teamV1, otherId).addTeamMember({ userId }),
      )
    )._tag,
  ).toBe('Success');
  const otherV1 = await Effect.runPromise(
    getAggregateVersionChain({
      key: { ...key, aggregateId: otherId, aggregateVersion: teamV1.version },
    }),
  );
  for (const release of [otherV1, other]) {
    await expect
      .poll(
        () =>
          release.getRepoTableRows({
            tableName: 'actorVersionRepoFanoutSubscribers',
          }),
        { timeout: 8000 },
      )
      .toMatchObject({
        result: { _tag: 'Success', success: { rows: [subscriber(userId, 2)] } },
      });
  }
  expect(
    (await Effect.runPromise(team.addTeamMember({ userId: 'user_alice' })))
      ._tag,
  ).toBe('Success');
  await expect
    .poll(subscribers, { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([
        subscriber(userId, 3),
        subscriber('user_alice', 3),
      ]),
    );

  const token = /^__session[^=]*=([^;]+)/u.exec(
    env.TEST_CLERK_SESSIONS.bob,
  )?.[1];
  if (!token) expect.fail('Expected a fixture Clerk session token');
  const access = await new AggregateApi({
    systemName: system.name,
    ...owner,
  }).authenticate({ aggregateId, credentials: { token } });
  const sessionName = 'team';
  const session = await access.openSession({
    sessionName,
    aggregateSessionLock: makeAggregateSessionLock({
      identity: member.authentication.identity,
      ...owner,
      sessionName,
      claimsSchema: member.claimsSchema,
      models: member.exposedModels,
      modelNames: Object.keys(member.exposedModels),
      contracts: member.contracts,
    }),
  });
  const snapshotRequest: Parameters<typeof session.getSnapshot>[0] = {
    args: [{ nodeId: null }],
    traceContext: null,
  };
  const ticketRequest: Parameters<typeof session.createWebSocketTicket>[0] = {
    args: [],
    traceContext: null,
  };
  expect((await session.getSnapshot(snapshotRequest)).result._tag).toBe(
    'Success',
  );
  for (const [connectionId, open] of [
    ['first', true],
    ['last', true],
    ['first', false],
    ['last', false],
  ] as const) {
    expect((await actor.setSessionDemand(connectionId, open)).result._tag).toBe(
      'Success',
    );
  }
  expect((await Effect.runPromise(team.addTeamMember({ userId })))._tag).toBe(
    'Success',
  );
  await expect
    .poll(subscribers, { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([
        subscriber(userId, 4),
        subscriber('user_alice', 4),
      ]),
    );
  expect((await actor.setSessionDemand('reopened', true)).result._tag).toBe(
    'Success',
  );
  await evictDurableObject(actor);
  expect(
    (await Effect.runPromise(team.removeTeamMember({ userId })))._tag,
  ).toBe('Success');
  await expect
    .poll(subscribers, { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([
        subscriber(userId, 5),
        subscriber('user_alice', 5),
      ]),
    );
  for (const { result } of [
    await session.getSnapshot(snapshotRequest),
    await session.createWebSocketTicket(ticketRequest),
  ]) {
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'session-access-revoked' },
    });
    expect(result).not.toHaveProperty('success');
  }

  expect((await actor.setSessionDemand('reopened', false)).result._tag).toBe(
    'Success',
  );
  await expect
    .poll(subscribers, { timeout: 8000 })
    .toEqual([subscriber('user_alice', 5)]);
  const retained = await materializationHead();
  expect(retained).toMatchObject([{ aggregateIndex: 5 }]);
  await evictDurableObject(actor);
  expect(
    (await Effect.runPromise(team.addTeamMember({ userId: 'user_alice' })))
      ._tag,
  ).toBe('Success');
  await expect
    .poll(subscribers, { timeout: 8000 })
    .toEqual([subscriber('user_alice', 6)]);
  expect(await materializationHead()).toEqual(retained);

  expect((await Effect.runPromise(team.addTeamMember({ userId })))._tag).toBe(
    'Success',
  );
  await expect
    .poll(subscribers, { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([
        subscriber(userId, 7),
        subscriber('user_alice', 7),
      ]),
    );
  expect(await materializationHead()).toMatchObject([{ aggregateIndex: 7 }]);
  expect((await session.getSnapshot(snapshotRequest)).result._tag).toBe(
    'Success',
  );
}, 40000);
