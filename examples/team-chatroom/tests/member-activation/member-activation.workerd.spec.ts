import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeActorApi, makeSystemApi } from '@zerospin/sdk/server';
import type { AggregateActorVersionRepo } from '@zerospin/system-worker/AggregateActorVersionRepo/AggregateActorVersionRepo';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import { getAggregateVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { assert, beforeAll, expect, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Use the real Worker Session and the test-only Actor Repo binding. */
import { aggregateActorVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateApi } from '../../../../packages/system-worker/src/AggregateApi/AggregateApi.ts';
import { AggregateChain } from '../../../../packages/system-worker/src/AggregateChain/AggregateChain.ts';
import { aggregateVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import {
  isWorkerdProject,
  testIn,
} from '../../../../packages/system-worker/tests/workerdProject.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      TEAM_DISCOVERY_SYSTEM: Fetcher;
      TEAM_MEMBER_ACTOR_REPO: DurableObjectNamespace<AggregateActorVersionRepo>;
      TEAM_BRANCH_ACTOR_REPO: DurableObjectNamespace<AggregateActorVersionRepo>;
      TEST_CLERK_SESSIONS: { alice: string; bob: string; expired: string };
    }
  }
}

const { 1: teamV1, 2: teamV2, 3: teamV3 } = system.aggregates.team.releases;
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
  if (isWorkerdProject('member-activation-owner')) {
    const catalog = env.SYSTEM_REPO.getByName('system');
    await Effect.runPromise(
      readRpcEnvelope(
        await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
      ),
    );
  } else {
    await Effect.runPromise(api.acceptSystemSpec());
  }
  await Effect.runPromise(api.initialize());
});

testIn('member-activation-owner')(
  'recovers Bob’s first discovery after removal and owner restart',
  async () => {
    const aggregateId = 'member-first-discovery';
    const userId = 'user_bob';
    const aliceId = 'user_alice';
    const key = { systemId: getInstanceSystemId(), ...owner, aggregateId };
    const ownerRepo = env.AGGREGATE_VERSION_REPO.getByName(
      Effect.runSync(aggregateVersionRepoNameUtils.makeName(key)),
    );
    const actorRepoName = Effect.runSync(
      aggregateActorVersionRepoNameUtils.makeName({
        ...key,
        identity: { userId },
      }),
    );
    const actor = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(actorRepoName);
    const history = await Effect.runPromise(getAggregateVersionChain({ key }));

    const subscriber = (
      memberId: string,
      acknowledgedAggregateIndex: number,
    ) => ({
      actorName: member.name,
      identityKey: JSON.stringify({ userId: memberId }),
      acknowledgedAggregateIndex,
    });
    const subscribers = () =>
      history.getRepoTableRows({
        tableName: 'actorVersionRepoFanoutSubscribers',
      });
    expect(
      await Effect.runPromise(
        api.executeSystemAggregateCommand(teamV2, {
          aggregateId,
          contractName: 'addTeamMember',
          payload: { userId: aliceId },
        }),
      ),
    ).toMatchObject({ _tag: 'Success' });
    await expect.poll(subscribers, { timeout: 8000 }).toMatchObject({
      result: { _tag: 'Success', success: { rows: [subscriber(aliceId, 1)] } },
    });

    const token = /^__session[^=]*=([^;]+)/u.exec(
      env.TEST_CLERK_SESSIONS.alice,
    )?.[1];
    if (!token) expect.fail('Expected a fixture Clerk session token');
    using _fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input, init) =>
        env.TEAM_DISCOVERY_SYSTEM.fetch(input, init),
      );
    const alice = makeActorApi({
      url: 'https://api.team-chatroom.zerospin.localhost',
    })
      .getAggregateApi(teamV2, aggregateId)
      .actors.member({
        credentials: { token },
      });

    // Stop the discovery outbox before its first handoff.
    let blocked = false;
    await runInDurableObject(ownerRepo, (_repo, { storage }) => {
      const list = storage.kv.list.bind(storage.kv);
      vi.spyOn(storage.kv, 'list').mockImplementation(options => {
        if (
          options?.prefix === 'actor-discovery/pending/' &&
          options.limit === 100
        ) {
          blocked = true;
          throw new Error(
            'Fixture interrupted discovery delivery after commit',
          );
        }
        return list(options);
      });
    });

    try {
      expect(
        (
          await Effect.runPromise(
            api.executeSystemAggregateCommand(teamV2, {
              aggregateId,
              contractName: 'addTeamMember',
              payload: { userId },
            }),
          )
        )._tag,
      ).toBe('Success');
      await expect.poll(() => blocked, { timeout: 8000 }).toBe(true);
      await expect.poll(subscribers, { timeout: 8000 }).toMatchObject({
        result: {
          _tag: 'Success',
          success: { rows: [subscriber(aliceId, 2)] },
        },
      });
      expect(
        await Effect.runPromise(
          api.getRepoRegistrations({
            repoType: 'AggregateActorVersionRepo',
          }),
        ),
      ).not.toContainEqual(
        expect.objectContaining({ repoName: actorRepoName }),
      );
      expect(
        await Effect.runPromise(
          alice.sendMessage({
            messageId: 'msg_discovery',
            body: 'Before Bob’s removal',
            attachments: [],
          }),
        ),
      ).toMatchObject({ _tag: 'Success' });
      expect(
        (
          await Effect.runPromise(
            api.executeSystemAggregateCommand(teamV2, {
              aggregateId,
              contractName: 'removeTeamMember',
              payload: { userId },
            }),
          )
        )._tag,
      ).toBe('Success');
      expect(
        await runInDurableObject(ownerRepo, (_repo, { storage }) => ({
          pending: Array.from(
            storage.kv.list({ prefix: 'actor-discovery/pending/' }),
            ([key]) => key,
          ),
          members: storage.sql
            .exec('select "userId" from "membership"')
            .toArray(),
        })),
      ).toEqual({
        pending: [
          `actor-discovery/pending/0000000000000002/${member.name}/${member.version}/${JSON.stringify({ userId })}`,
        ],
        members: [{ userId: aliceId }],
      });
    } finally {
      await evictDurableObject(ownerRepo);
    }

    await runDurableObjectAlarm(ownerRepo);
    await expect.poll(subscribers, { timeout: 8000 }).toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          rows: [subscriber(aliceId, 4), subscriber(userId, 4)],
        },
      },
    });
    expect(
      await actor.getRepoTableRows({ tableName: 'materializationHead' }),
    ).toMatchObject({
      result: {
        _tag: 'Success',
        success: { rows: [{ aggregateIndex: 4, selectionDenied: true }] },
      },
    });
    expect(
      await actor.getRepoTableRows({ tableName: 'memberActivity' }),
    ).toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          rows: [
            { position: 2, commandName: 'addTeamMember' },
            { position: 3, commandName: 'sendMessage' },
          ],
        },
      },
    });
    expect(
      await actor.getRepoTableRows({ tableName: 'commandSchedules' }),
    ).toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          rows: [{ key: `digest/member/${userId}`, sourceIndex: 3 }],
        },
      },
    });
  },
  20000,
);

const it = testIn('member-activation');
it('advances the invitee feed while email verification remains on requests', async () => {
  using _fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const aggregateId = 'invitee-request-authorization';
  const invitee = teamV2.actors.invitee;
  const address = {
    aggregateName: teamV2.name,
    aggregateVersion: teamV2.version,
    actorName: invitee.name,
    actorVersion: invitee.version,
  };
  const team = instance.getAggregateApi(teamV2, aggregateId);
  expect(
    (await Effect.runPromise(team.addTeamMember({ userId: 'user_alice' })))
      ._tag,
  ).toBe('Success');
  expect(
    (
      await Effect.runPromise(
        team.setTeamAdmin({ userId: 'user_alice', admin: true }),
      )
    )._tag,
  ).toBe('Success');

  const [alice, bob] = [
    env.TEST_CLERK_SESSIONS.alice,
    env.TEST_CLERK_SESSIONS.bob,
  ].map(cookie => /^__session[^=]*=([^;]+)/u.exec(cookie)?.[1]);
  assert(alice && bob, 'Expected fixture Clerk sessions');
  const access = await new AggregateApi({
    systemName: system.name,
    ...address,
  }).authenticate({ aggregateId, credentials: { token: bob } });
  const sessionName = 'invitee';
  const session = await access.openSession({
    sessionName,
    aggregateSessionLock: makeAggregateSessionLock({
      ...address,
      sessionName,
      identity: invitee.authentication.identity,
      claimsSchema: invitee.claimsSchema,
      models: invitee.exposedModels,
      modelNames: [],
      contracts: invitee.contracts,
    }),
  });
  const { result: issued } = await session.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  assert(issued._tag === 'Success', 'Invitee socket ticket');
  const response = await SELF.fetch(
    'https://api.team-chatroom.zerospin.localhost/ws-aggregate-session-commands?ticket=' +
      encodeURIComponent(issued.success.ticket),
    { headers: { Upgrade: 'websocket' } },
  );
  const socket = response.webSocket;
  assert(socket, 'Invitee socket upgrade');
  socket.accept();
  try {
    const chain = await Effect.runPromise(
      getAggregateVersionChain({
        key: { ...address, aggregateId, systemId: getInstanceSystemId() },
      }),
    );
    const cursor = async () => {
      const { rows } = await Effect.runPromise(
        readRpcEnvelope(
          await chain.getRepoTableRows({
            tableName: 'actorVersionRepoFanoutSubscribers',
          }),
        ),
      );
      return rows.find(row => row.actorName === invitee.name)
        ?.acknowledgedAggregateIndex;
    };
    await expect.poll(cursor, { timeout: 8000 }).toBe(2);
    const admin = makeActorApi({
      url: 'https://api.team-chatroom.zerospin.localhost',
    })
      .getAggregateApi(teamV2, aggregateId)
      .actors.admin({ credentials: { token: alice } });
    expect(
      (
        await Effect.runPromise(
          admin.inviteMember({
            invitationId: 'inv_request_authorization',
            targetEmail: 'bob@example.org',
            targetUserId: null,
            role: 'member',
          }),
        )
      )._tag,
    ).toBe('Success');
    // An email offer would require Clerk in the request policy. The Actor
    // feed can acknowledge it using the local owner position alone.
    await expect.poll(cursor, { timeout: 8000 }).toBe(3);
  } finally {
    socket.close();
  }
}, 20_000);
it('keeps one pre-login feed through revocation and rejoin', async () => {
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
  const rowsSchema = Schema.Struct({ rows: Schema.Array(Schema.Unknown) });
  const readRows = async (repo: typeof actor, tableName: string) => {
    const result = await repo.getRepoTableRows({ tableName });
    return Schema.decodeUnknownSync(rowsSchema)(
      await Effect.runPromise(readRpcEnvelope(result)),
    ).rows;
  };
  const materializationHead = () => readRows(actor, 'materializationHead');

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
        result: {
          _tag: 'Success',
          success: { rows: [subscriber(userId, 2)] },
        },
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
  const sessionName = 'team';
  const openSession = async (
    aggregateVersion: number,
    actorVersion: number,
    credential = token,
  ) => {
    const address = { ...owner, aggregateVersion, actorVersion };
    const declaration =
      aggregateVersion === teamV1.version ? teamV1.actors.member : member;
    const access = await new AggregateApi({
      systemName: system.name,
      ...address,
    }).authenticate({ aggregateId, credentials: { token: credential } });
    return access.openSession({
      sessionName,
      aggregateSessionLock: makeAggregateSessionLock({
        identity: declaration.authentication.identity,
        ...address,
        sessionName,
        claimsSchema: declaration.claimsSchema,
        models: declaration.exposedModels,
        modelNames: Object.keys(declaration.exposedModels),
        contracts: declaration.contracts,
      }),
    });
  };
  const session = await openSession(teamV2.version, member.version);
  const snapshotRequest: Parameters<typeof session.getSnapshot>[0] = {
    args: [{ nodeId: null }],
    traceContext: null,
  };
  const ticketRequest: Parameters<typeof session.createWebSocketTicket>[0] = {
    args: [],
    traceContext: null,
  };
  expect((await session.getSnapshot(snapshotRequest)).result).toMatchObject({
    _tag: 'Success',
    success: {
      resources: expect.arrayContaining([
        expect.objectContaining({ modelName: 'memberActivity' }),
      ]),
    },
  });
  const readColdSnapshot = (authorizedSession: typeof session) =>
    vi.waitUntil(async () => {
      const { result } = await authorizedSession.getSnapshot(snapshotRequest);
      if (result._tag === 'Success') return result.success;
      if (result.failure.code !== 'actor-initializing') {
        expect.fail(JSON.stringify(result));
      }
    }, 8000);
  const decode = Schema.decodeUnknownSync(
    Schema.fromJsonString(AggregateSocketServerMessageSchema),
  );
  const openSocket = async (nodeId: string, authorizedSession = session) => {
    const { result: registration } = await authorizedSession.registerNode({
      args: [{ nodeId, create: true }],
      traceContext: null,
    });
    expect(registration).toEqual({ _tag: 'Success', success: 'registered' });
    const { result: snapshot } =
      await authorizedSession.getSnapshot(snapshotRequest);
    assert(snapshot._tag === 'Success', 'Authorized Member snapshot');
    const { aggregateIndex, dispositionChainHash, resolvedThrough } =
      snapshot.success;
    const { result: issued } =
      await authorizedSession.createWebSocketTicket(ticketRequest);
    assert(issued._tag === 'Success', 'Member socket ticket');
    const response = await SELF.fetch(
      'https://api.team-chatroom.zerospin.localhost/ws-aggregate-session-commands?ticket=' +
        encodeURIComponent(issued.success.ticket),
      { headers: { Upgrade: 'websocket' } },
    );
    assert(response.webSocket, 'Member socket upgrade');
    const socket = response.webSocket;
    const frames: ReturnType<typeof decode>[] = [];
    let closed: { code: number; reason: string } | undefined;
    socket.addEventListener('message', event => {
      frames.push(decode(event.data));
    });
    socket.addEventListener('close', event => {
      closed = { code: event.code, reason: event.reason };
    });
    socket.accept();
    try {
      await vi.waitUntil(
        () => frames.some(frame => frame.type === 'ready'),
        8000,
      );
      socket.send(
        JSON.stringify({
          type: 'resume',
          nodeId,
        }),
      );
      socket.send(
        JSON.stringify({
          type: 'readResourceChanges',
          request: { afterIndex: null },
        }),
      );
      const { page } = await vi.waitUntil(
        () => frames.find(frame => frame.type === 'resourcePage'),
        8000,
      );
      assert(page.checkpoint && page.view, 'Final Member page');
      expect(page.checkpoint).toEqual({
        aggregateIndex,
        dispositionChainHash,
      });
      socket.send(
        JSON.stringify({
          type: 'follow',
          checkpoint: page.checkpoint,
          view: page.view,
          outcomeIndex: resolvedThrough,
        }),
      );
      await vi.waitUntil(
        () => frames.some(frame => frame.type === 'following'),
        8000,
      );
      return {
        socket,
        frames,
        closed: () => closed,
        [Symbol.dispose]: () => {
          if (socket.readyState === WebSocket.OPEN) socket.close();
        },
      };
    } catch (error) {
      socket.close();
      throw error;
    }
  };

  using first = await openSocket('node_member_first');
  using last = await openSocket('node_member_last');
  const sharedFeed = await subscribers();
  expect(sharedFeed).toHaveLength(2);
  expect(sharedFeed).toEqual(
    expect.arrayContaining([
      subscriber(userId, 3),
      subscriber('user_alice', 3),
    ]),
  );
  first.socket.close();
  await vi.waitUntil(first.closed, 8000);
  expect(await subscribers()).toEqual(sharedFeed);
  last.socket.close();
  await vi.waitUntil(last.closed, 8000);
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
  using reopened = await openSocket('node_member_last');
  const { result: pendingReconnect } =
    await session.createWebSocketTicket(ticketRequest);
  assert(
    pendingReconnect._tag === 'Success',
    'Pre-revocation reconnect ticket',
  );
  await evictDurableObject(actor);
  expect(
    (await Effect.runPromise(team.removeTeamMember({ userId })))._tag,
  ).toBe('Success');
  await expect.poll(reopened.closed, { timeout: 8000 }).toEqual({
    code: 4003,
    reason: 'session-access-revoked',
  });
  expect(reopened.frames.filter(frame => frame.type === 'livePatch')).toEqual(
    [],
  );
  const deniedUpgrade = await SELF.fetch(
    'https://api.team-chatroom.zerospin.localhost/ws-aggregate-session-commands?ticket=' +
      encodeURIComponent(pendingReconnect.success.ticket),
    { headers: { Upgrade: 'websocket' } },
  );
  expect(deniedUpgrade.status).toBe(401);
  expect(deniedUpgrade.webSocket).toBeFalsy();
  for (const { result } of [
    await session.getSnapshot(snapshotRequest),
    await session.createWebSocketTicket(ticketRequest),
    await session.registerNode({
      args: [{ nodeId: 'node_member_revoked', create: true }],
      traceContext: null,
    }),
  ]) {
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'session-access-revoked' },
    });
    expect(result).not.toHaveProperty('success');
  }

  await expect
    .poll(subscribers, { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([
        subscriber(userId, 5),
        subscriber('user_alice', 5),
      ]),
    );
  const retained = await materializationHead();
  expect(retained).toMatchObject([{ aggregateIndex: 5 }]);
  expect(await readRows(actor, 'resourceChangeIndex')).toContainEqual(
    expect.objectContaining({ lastIndex: 5, modelName: 'memberActivity' }),
  );
  await evictDurableObject(actor);
  expect(
    (await Effect.runPromise(team.addTeamMember({ userId: 'user_alice' })))
      ._tag,
  ).toBe('Success');
  await expect
    .poll(subscribers, { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([
        subscriber(userId, 6),
        subscriber('user_alice', 6),
      ]),
    );
  expect(await materializationHead()).toMatchObject([{ aggregateIndex: 6 }]);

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
  using restored = await openSocket('node_member_last');
  expect(restored.closed()).toBeUndefined();
  expect(await readRows(actor, 'memberActivity')).toContainEqual(
    expect.objectContaining({ position: 1, commandName: 'addTeamMember' }),
  );
  const aliceToken = /^__session[^=]*=([^;]+)/u.exec(
    env.TEST_CLERK_SESSIONS.alice,
  )?.[1];
  if (!aliceToken) expect.fail('Expected a fixture Clerk session token');
  const alice = makeActorApi({
    url: 'https://api.team-chatroom.zerospin.localhost',
  })
    .getAggregateApi(teamV2, aggregateId)
    .actors.member({
      credentials: { token: aliceToken },
    });
  expect(
    (
      await Effect.runPromise(
        alice.sendMessage({
          messageId: 'msg_activity',
          body: 'An update from Alice',
          attachments: [],
        }),
      )
    )._tag,
  ).toBe('Success');
  await expect
    .poll(() => restored.frames, { timeout: 8000 })
    .toContainEqual(
      expect.objectContaining({
        type: 'livePatch',
        through: expect.objectContaining({ aggregateIndex: 8 }),
        resolutions: [],
      }),
    );
  restored.socket.close();
  await vi.waitUntil(restored.closed, 8000);
  expect(
    await Effect.runPromise(
      alice.sendMessage({
        messageId: 'msg_activity',
        body: 'A conflicting update',
        attachments: [],
      }),
    ),
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'message-id-conflict' },
  });
  await expect
    .poll(materializationHead, { timeout: 8000 })
    .toMatchObject([{ aggregateIndex: 9 }]);
  const result = (await session.getSnapshot(snapshotRequest)).result;
  if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
  const liveActivity = result.success.resources.filter(
    row => row.modelName === 'memberActivity',
  );
  expect(
    liveActivity.map(({ position, commandName, outcome }) => ({
      position,
      commandName,
      outcome,
    })),
  ).toEqual([
    { position: 1, commandName: 'addTeamMember', outcome: 'Success' },
    { position: 2, commandName: 'addTeamMember', outcome: 'Success' },
    { position: 3, commandName: 'addTeamMember', outcome: 'Success' },
    { position: 4, commandName: 'addTeamMember', outcome: 'Success' },
    { position: 7, commandName: 'addTeamMember', outcome: 'Success' },
    { position: 8, commandName: 'sendMessage', outcome: 'Success' },
    { position: 9, commandName: 'sendMessage', outcome: 'Failure' },
  ]);

  // The new release starts with inherited owner resources and no Actor feed.
  const branch = instance.getAggregateApi(teamV3, aggregateId);
  expect(
    (await Effect.runPromise(branch.setTeamAdmin({ userId, admin: false })))
      ._tag,
  ).toBe('Success');
  const branchSession = await openSession(
    teamV3.version,
    teamV3.actors.member.version,
  );
  const rebuilt = await readColdSnapshot(branchSession);
  expect(rebuilt.aggregateIndex).toBe(10);
  expect(
    rebuilt.resources.filter(row => row.modelName === 'memberActivity'),
  ).toEqual(liveActivity);
  const branchKey = {
    ...key,
    aggregateVersion: teamV3.version,
    actorVersion: teamV3.actors.member.version,
  };
  const branchHistory = await Effect.runPromise(
    getAggregateVersionChain({ key: branchKey }),
  );
  expect(
    await branchHistory.getRepoTableRows({
      tableName: 'actorVersionRepoFanoutSubscribers',
    }),
  ).toMatchObject({ result: { _tag: 'Success', success: { rows: [] } } });
  const branchActor = env.TEAM_BRANCH_ACTOR_REPO.getByName(
    Effect.runSync(
      aggregateActorVersionRepoNameUtils.makeName({
        ...branchKey,
        identity: { userId },
      }),
    ),
  );
  expect(
    (await Effect.runPromise(branch.setTeamAdmin({ userId, admin: true })))
      ._tag,
  ).toBe('Success');
  expect(
    (await Effect.runPromise(branch.setTeamAdmin({ userId, admin: false })))
      ._tag,
  ).toBe('Success');
  const settled = await readColdSnapshot(branchSession);
  expect(settled.aggregateIndex).toBe(12);
  expect(settled.resources).toEqual(rebuilt.resources);
  const changes = await readRows(branchActor, 'resourceChangeIndex');
  expect(changes).not.toContainEqual(
    expect.objectContaining({ lastIndex: 12 }),
  );
  const branchActivity = await readRows(branchActor, 'memberActivity');
  expect(branchActivity).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ position: 11, commandName: 'setTeamAdmin' }),
      expect.objectContaining({ position: 12, commandName: 'setTeamAdmin' }),
    ]),
  );

  // A socket enrolls the previously materialized Actor without rewinding its view.
  using branchSocket = await openSocket('node_member_branch', branchSession);
  await expect
    .poll(() => branchActor.getInitializationStatus(), { timeout: 8000 })
    .toMatchObject({
      result: { _tag: 'Success', success: { status: 'ready' } },
    });
  expect(await readRows(branchActor, 'actorEnrollment')).toMatchObject([
    { caughtUpThrough: 0 },
  ]);
  expect(await readRows(branchActor, 'materializationHead')).toMatchObject([
    {
      aggregateIndex: 12,
      dispositionChainHash: settled.dispositionChainHash,
    },
  ]);
  branchSocket.socket.close();
  await vi.waitUntil(branchSocket.closed, 8000);

  const originalSession = await openSession(
    teamV1.version,
    teamV1.actors.member.version,
  );
  const omitted = await readColdSnapshot(originalSession);
  expect(omitted.resources).not.toContainEqual(
    expect.objectContaining({ modelName: 'memberActivity' }),
  );

  for (let position = 13; position <= 33; position++) {
    expect(
      (await Effect.runPromise(team.addTeamMember({ userId: 'user_alice' })))
        ._tag,
    ).toBe('Success');
  }
  const retainedActivity = (await session.getSnapshot(snapshotRequest)).result;
  if (retainedActivity._tag !== 'Success') {
    expect.fail(JSON.stringify(retainedActivity));
  }
  expect(
    retainedActivity.success.resources
      .filter(row => row.modelName === 'memberActivity')
      .map(row => row.position)
      .sort((a, b) => Number(a) - Number(b)),
  ).toEqual(Array.from({ length: 20 }, (_, offset) => offset + 14));

  const repo = await Effect.runPromise(getAggregateVersionRepo({ key }));
  const ownerSchedules = async () =>
    (await repo.getRepoTableRows({ tableName: 'commandSchedules' })).result;
  expect(await ownerSchedules()).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ key: 'digest/team', sourceIndex: 8 }] },
  });
  expect(await readRows(actor, 'commandSchedules')).toMatchObject([
    { key: 'digest/member/user_bob', sourceIndex: 8 },
  ]);

  expect(
    await Effect.runPromise(
      alice.sendMessage({
        messageId: 'msg_digest',
        body: 'Another update',
        attachments: [],
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  const sourceIndex = 34;
  const source = await vi.waitFor(
    async () => {
      const page = (
        await history.getEvaluatedCommandPage({ afterIndex: sourceIndex - 1 })
      ).result;
      const evaluated =
        page._tag === 'Success' ? page.success.rows[0] : undefined;
      if (!evaluated) {
        throw new Error('Waiting for the evaluation that replaced both timers');
      }
      expect(evaluated).toMatchObject({
        aggregateIndex: sourceIndex,
        commandName: 'sendMessage',
      });
      return evaluated;
    },
    { timeout: 8000 },
  );
  const dueAt = new Date(source.outcome.finalizedAt).getTime() + 600_000;
  const chain = Effect.runSync(
    AggregateChain.getRepo({
      key: {
        systemId: key.systemId,
        aggregateName: key.aggregateName,
        aggregateId,
      },
    }),
  );
  const ownerTimer = await ownerSchedules();
  if (ownerTimer._tag !== 'Success') {
    expect.fail('Expected the Team-wide timer');
  }
  const memberTimers = () => readRows(actor, 'commandSchedules');
  await expect
    .poll(memberTimers, { timeout: 8000 })
    .toMatchObject([{ key: 'digest/member/user_bob', sourceIndex, dueAt }]);
  const readTimer = Schema.decodeUnknownSync(
    Schema.Struct({
      key: Schema.String,
      sourceIndex: Schema.Int,
      dueAt: Schema.Int,
      payload: Schema.String,
    }),
  );
  const ownerOffer = readTimer(ownerTimer.success.rows[0]);
  const memberOffer = readTimer((await memberTimers())[0]);
  expect(ownerOffer).toMatchObject({
    key: 'digest/team',
    sourceIndex,
    dueAt,
  });
  expect(memberOffer).toMatchObject({
    key: 'digest/member/user_bob',
    sourceIndex,
    dueAt,
  });
  expect(JSON.parse(ownerOffer.payload)).toEqual({
    recipientId: null,
    throughIndex: sourceIndex,
    messageCount: 2,
  });
  expect(JSON.parse(memberOffer.payload)).toEqual({
    recipientId: userId,
    throughIndex: sourceIndex,
    messageCount: 2,
  });

  expect(
    await Effect.runPromise(
      alice.sendMessage({
        messageId: 'msg_after_digest',
        body: 'A later update',
        attachments: [],
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });

  // Exercise original execution with the captured payload after a newer
  // message. The separate digest fixture exercises alarm-driven admission.
  const digestPositions = new Map<string, number>();
  const readNodeProducers = () =>
    runInDurableObject(chain, ({ db, schema }) =>
      db.select().from(schema.nodeProducers).all(),
    );
  const nodeProducers = await readNodeProducers();
  for (const [offer, hook] of [
    [ownerOffer, 'owner'],
    [memberOffer, 'actor:member'],
  ] as const) {
    const occurrence = { key: offer.key, sourceIndex: offer.sourceIndex };
    const admission = (
      await chain.admitScheduledAggregateCommand({
        aggregateName: teamV2.name,
        aggregateVersion: teamV2.version,
        aggregateId,
        origin: 'scheduled',
        hook,
        schedule: occurrence,
        commandName: 'publishTeamDigest',
        contractVersion: 1,
        payload: offer.payload,
      })
    ).result;
    if (admission._tag !== 'Success') expect.fail(JSON.stringify(admission));
    const { id, aggregateIndex } = admission.success;
    digestPositions.set(hook, aggregateIndex);
    expect(
      (await chain.readScheduledCommandAdmission(occurrence)).result,
    ).toEqual({
      _tag: 'Success',
      success: { id, ownerIndex: aggregateIndex },
    });
    const { result: stored } = await chain.getAggregateCommand({
      aggregateIndex,
    });
    expect(stored).toMatchObject({
      _tag: 'Success',
      success: {
        id,
        aggregateName: teamV2.name,
        aggregateId,
        aggregateVersion: teamV2.version,
        origin: 'scheduled',
        schedule: occurrence,
        payload: offer.payload,
      },
    });
    assert(stored._tag === 'Success' && stored.success);
    for (const field of ['actorName', 'sessionId', 'nodeId', 'pushIndex']) {
      expect(stored.success).not.toHaveProperty(field);
    }
  }
  await expect
    .poll(
      async () => {
        const result = (
          await history.getEvaluatedCommandPage({
            afterIndex: sourceIndex + 1,
          })
        ).result;
        return result._tag === 'Success' ? result.success.rows : [];
      },
      { timeout: 8000 },
    )
    .toMatchObject([
      { origin: 'scheduled', outcome: { _tag: 'Success' } },
      { origin: 'scheduled', outcome: { _tag: 'Success' } },
    ]);
  expect(await readNodeProducers()).toEqual(nodeProducers);
  const aliceSession = await openSession(
    teamV2.version,
    member.version,
    aliceToken,
  );
  const bobSelection = (await session.getSnapshot(snapshotRequest)).result;
  const aliceSelection = (await aliceSession.getSnapshot(snapshotRequest))
    .result;
  if (bobSelection._tag !== 'Success' || aliceSelection._tag !== 'Success') {
    expect.fail(
      'Expected authorized Team snapshots after both digest evaluations',
    );
  }
  const bobDigests = bobSelection.success.resources.filter(
    row => row.modelName === 'teamDigest',
  );
  const aliceDigests = aliceSelection.success.resources.filter(
    row => row.modelName === 'teamDigest',
  );
  expect(bobDigests).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        recipientId: null,
        throughIndex: sourceIndex,
        messageCount: 2,
      }),
      expect.objectContaining({
        recipientId: userId,
        throughIndex: sourceIndex,
        messageCount: 2,
      }),
    ]),
  );
  expect(bobDigests).toHaveLength(2);
  expect(aliceDigests).toMatchObject([
    { recipientId: null, throughIndex: sourceIndex, messageCount: 2 },
  ]);
  const bobDigestActivity = bobSelection.success.resources.filter(
    row =>
      row.modelName === 'memberActivity' &&
      row.commandName === 'publishTeamDigest',
  );
  expect(bobDigestActivity).toMatchObject([
    {
      position: digestPositions.get('actor:member'),
      outcome: 'Success',
      visible: true,
    },
  ]);
  expect(bobDigestActivity).not.toContainEqual(
    expect.objectContaining({ position: digestPositions.get('owner') }),
  );
  expect(aliceSelection.success.resources).not.toContainEqual(
    expect.objectContaining({
      modelName: 'memberActivity',
      commandName: 'publishTeamDigest',
    }),
  );
}, 40000);
