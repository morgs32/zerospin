import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeActorApi, makeSystemApi } from '@zerospin/sdk/server';
import type { AggregateActorVersionRepo } from '@zerospin/system-worker/AggregateActorVersionRepo/AggregateActorVersionRepo';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import { getAggregateVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { assert, beforeAll, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Use the real Worker Session and the test-only Actor Repo binding. */
import { AggregateActorChain } from '../../../../packages/system-worker/src/AggregateActorChain/AggregateActorChain.ts';
import { getAggregateActorChain } from '../../../../packages/system-worker/src/AggregateActorChain/getAggregateActorChain.ts';
import { aggregateActorVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateApi } from '../../../../packages/system-worker/src/AggregateApi/AggregateApi.ts';
import { AggregateChain } from '../../../../packages/system-worker/src/AggregateChain/AggregateChain.ts';
import { getAggregateVersionRepo } from '../../../../packages/system-worker/src/AggregateVersionRepo/getAggregateVersionRepo.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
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
  const decode = Schema.decodeUnknownSync(
    Schema.fromJsonString(AggregateSocketServerMessageSchema),
  );
  const openSocket = async (nodeId: string) => {
    const { result: registration } = await session.registerNode({
      args: [{ nodeId, create: true }],
      traceContext: null,
    });
    expect(registration).toEqual({ _tag: 'Success', success: 'registered' });
    const { result: snapshot } = await session.getSnapshot(snapshotRequest);
    assert(snapshot._tag === 'Success', 'Authorized Member snapshot');
    const { aggregateIndex, dispositionChainHash, resolvedThrough } =
      snapshot.success;
    const { result: issued } =
      await session.createWebSocketTicket(ticketRequest);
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
          aggregateIndex,
          dispositionChainHash,
          outcomeIndex: resolvedThrough,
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
      expect(page.checkpoint).toEqual({ aggregateIndex, dispositionChainHash });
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
  // Lose Bob's publication reply after the Chain commits Alice's message.
  const append = AggregateActorChain.prototype.appendExposedCommands;
  type IPublication = Parameters<typeof append>[0]['commands'][number];
  const published: IPublication[] = [];
  using _publication = vi
    .spyOn(AggregateActorChain.prototype, 'appendExposedCommands')
    .mockImplementation(async function (this: AggregateActorChain, input) {
      const reply = await append.call(this, input);
      if (
        reply.result._tag === 'Success' &&
        input.sourceKey.aggregateId === aggregateId &&
        input.sourceKey.aggregateVersion === teamV2.version &&
        input.sourceKey.identity.userId === userId
      ) {
        const first = !published.some(row => row.aggregateIndex === 8);
        published.push(...input.commands);
        if (first && published.some(row => row.aggregateIndex === 8)) {
          throw new Error('Fixture lost Member publication reply');
        }
      }
      return reply;
    });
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
  using restored = await openSocket('node_member_last');
  expect(restored.closed()).toBeUndefined();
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
  await expect
    .poll(() => published.filter(row => row.aggregateIndex === 8), {
      timeout: 8000,
    })
    .toHaveLength(2);
  const [first, retry] = published.filter(row => row.aggregateIndex === 8);
  expect(retry).toEqual(first);
  expect(published.find(row => row.aggregateIndex === 5)?.delta).toMatchObject({
    upserted: [],
    deleted: expect.arrayContaining([
      expect.objectContaining({ modelName: 'memberActivity' }),
    ]),
  });
  expect(
    published.find(row => row.aggregateIndex === 7)?.delta.upserted,
  ).toContainEqual(
    expect.objectContaining({ modelName: 'memberActivity', position: 1 }),
  );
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
  const rebuilt = (await branchSession.getSnapshot(snapshotRequest)).result;
  if (rebuilt._tag !== 'Success') expect.fail(JSON.stringify(rebuilt));
  expect(rebuilt.success.aggregateIndex).toBe(10);
  expect(
    rebuilt.success.resources.filter(row => row.modelName === 'memberActivity'),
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
  const settled = (await branchSession.getSnapshot(snapshotRequest)).result;
  if (settled._tag !== 'Success') expect.fail(JSON.stringify(settled));
  expect(settled.success.aggregateIndex).toBe(12);
  expect(settled.success.resources).toEqual(rebuilt.success.resources);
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

  // Demand after a snapshot starts replay at genesis without rewinding the view.
  expect(
    (await branchActor.setSessionDemand('after-snapshot', true)).result._tag,
  ).toBe('Success');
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
      dispositionChainHash: settled.success.dispositionChainHash,
    },
  ]);
  expect(
    (await branchActor.setSessionDemand('after-snapshot', false)).result._tag,
  ).toBe('Success');

  const originalSession = await openSession(
    teamV1.version,
    teamV1.actors.member.version,
  );
  const omitted = (await originalSession.getSnapshot(snapshotRequest)).result;
  if (omitted._tag !== 'Success') expect.fail(JSON.stringify(omitted));
  expect(omitted.success.resources).not.toContainEqual(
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
  expect(ownerOffer).toMatchObject({ key: 'digest/team', sourceIndex, dueAt });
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
  for (const [offer, hook] of [
    [ownerOffer, 'owner'],
    [memberOffer, 'actor:member'],
  ] as const) {
    const admission = (
      await chain.admitScheduledAggregateCommand({
        aggregateName: teamV2.name,
        aggregateVersion: teamV2.version,
        aggregateId,
        origin: 'scheduled',
        hook,
        schedule: { key: offer.key, sourceIndex: offer.sourceIndex },
        commandName: 'publishTeamDigest',
        contractVersion: 1,
        payload: offer.payload,
      })
    ).result;
    if (admission._tag !== 'Success') expect.fail(JSON.stringify(admission));
    digestPositions.set(hook, admission.success.aggregateIndex);
  }
  await expect
    .poll(
      async () => {
        const result = (
          await history.getEvaluatedCommandPage({ afterIndex: sourceIndex + 1 })
        ).result;
        return result._tag === 'Success' ? result.success.rows : [];
      },
      { timeout: 8000 },
    )
    .toMatchObject([
      { origin: 'scheduled', outcome: { _tag: 'Success' } },
      { origin: 'scheduled', outcome: { _tag: 'Success' } },
    ]);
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
