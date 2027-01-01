import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { mediaLibraryStorage } from '@zerospin/media-library/server';
import { whereSource } from '@zerospin/sdk';
import { makeSystemApi } from '@zerospin/sdk/server';
import { newWebSocketRpcSession } from 'capnweb';
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Invoke Team Chatroom's app routes against its actual release Workers.
import {
  getTeamAttachment,
  uploadPersonalAsset,
} from '../../../../examples/team-chatroom/src/server/attachments.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Read the same model in Team and its subscribers.
import { teamInvitationV1 } from '../../../../examples/team-chatroom/src/zerospin/models/teamInvitationV1.ts';
import type { AggregateActorVersionRepo } from '../../src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts';
import { aggregateActorVersionRepoNameUtils } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateApi } from '../../src/AggregateApi/AggregateApi.ts';
import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { InstanceRouter } from '../../src/InstanceRouter.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import { getServiceChain } from '../../src/ServiceChain/getServiceChain.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { makeCallerLifetime } from '../../src/SystemApi/makeCallerLifetime.ts';
import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { system, teamV1 } from './system.ts';

const teamV2 = system.aggregates.team.releases[2];

declare global {
  namespace Cloudflare {
    interface Env {
      PUBLIC_FILES: R2Bucket;
      TEAM_MEMBER_ACTOR_REPO: DurableObjectNamespace<AggregateActorVersionRepo>;
      TEST_CLERK_SESSIONS: { alice: string; bob: string; expired: string };
    }
  }
}

const appOrigin = 'https://team-chatroom.zerospin.localhost';
const apiUrl = 'https://api.team-chatroom.zerospin.localhost';
const { alice, bob, expired } = env.TEST_CLERK_SESSIONS;
const { ZEROSPIN_SECRET_KEY: secretKey, PUBLIC_FILES: files } = env;
if (!secretKey) throw new Error('Fixture Instance secret is missing');
const app = {
  bindings: { ...env, ZEROSPIN_SYSTEM_URL: apiUrl },
  storage: mediaLibraryStorage(env),
};
const instance = makeSystemApi({ url: apiUrl, secretKey });
const api = getNativeSystemApi(getInstanceSystemId());

function uploadRequest(cookie: string, assetId?: string) {
  const body = new FormData();
  const file = new File([assetId ?? 'missing'], 'file.txt', {
    type: 'text/plain',
  });
  body.append('file', file);
  const headers = new Headers({ Cookie: cookie });
  if (assetId !== undefined) headers.set('Idempotency-Key', assetId);
  return new Request(appOrigin + '/api/me/files', {
    method: 'POST',
    headers,
    body,
  });
}

function download(teamId: string, assetId: string, cookie?: string) {
  const url = `${appOrigin}/api/teams/${teamId}/files/${assetId}`;
  const request = new Request(url, {
    headers: cookie ? { Cookie: cookie } : {},
  });
  return [request, { teamId, assetId }, app] as const;
}

beforeAll(async () => {
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
});

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    SELF.fetch(input, init),
  );
});
afterEach(() => vi.restoreAllMocks());

it.each([
  ['missing', undefined],
  ['invalid', '__session=invalid; __client_uat=1'],
  ['expired', expired],
] as const)(
  'rejects %s Clerk sessions before reading Team files',
  async (_, cookie) => {
    const response = await getTeamAttachment(
      ...download('red', 'unknown', cookie),
    );
    expect(response.status).toBe(401);
    expect(response.body).toBeNull();
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each([
  ['expired session', expired, 'expired.txt', 401],
  ['missing key', alice, undefined, 400],
  ['invalid prefix', alice, '.hidden', 400],
  ['invalid character', alice, 'a/b', 400],
  ['long key', alice, 'a'.repeat(129), 400],
] as const)(
  'refuses upload before storage and registration for %s',
  async (_, cookie, assetId, status) => {
    const before = await files.list();
    const request = uploadRequest(cookie, assetId);
    const upload = await uploadPersonalAsset(request, app);
    expect(upload.status).toBe(status);
    expect(await files.list()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  },
);

const directTeam = instance.getAggregateApi(teamV2, 'uploads');
const aliceFacts = { identity: { userId: 'user_alice' }, claims: {} };
const forgedMessage = {
  messageId: 'msg_untrusted',
  body: 'Forged',
  attachments: [],
} as const;
it.each([
  ['undefined', undefined],
  ['equal to identity', 'user_alice'],
  ['a different user', 'user_bob'],
] as const)(
  'rejects a sender key that is %s before sending',
  async (_, senderUserId) => {
    const member = directTeam.actors.member(aliceFacts);
    // @ts-expect-error Untyped callers can supply a protected key even when undefined.
    const sent = member.sendMessage({ ...forgedMessage, senderUserId });
    expect(await Effect.runPromise(sent.pipe(Effect.flip))).toMatchObject({
      code: 'actor-protected-payload-field',
    });
    expect(fetch).not.toHaveBeenCalled();
  },
);

it('requires System to provide the sender before sending', async () => {
  // @ts-expect-error System must supply a sender.
  const incomplete = directTeam.sendMessage(forgedMessage);
  expect(await Effect.runPromise(incomplete.pipe(Effect.flip))).toMatchObject({
    code: 'validate-command-payload-failed',
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects credentials mixed into trusted facts before sending', async () => {
  const forged = directTeam.actors
    // @ts-expect-error Only the authenticated facts can be asserted.
    .member({ ...aliceFacts, credentials: {} })
    .sendMessage(forgedMessage);
  expect(await Effect.runPromise(forged.pipe(Effect.flip))).toMatchObject({
    code: 'actor-facts-invalid',
  });
  expect(fetch).not.toHaveBeenCalled();
});

/*
 * 1. Initialize an existing Team and enroll another on its first command.
 * 2. Lose the existing Team’s apply reply and verify the same admission on retry.
 * 3. Refuse forged imports without admitting or mutating anything.
 * 4. Refuse the sender’s attempts to read or answer either offer.
 * 5. Accept one offer and verify membership and invitation state on both Teams.
 * 6. Decline the other offer without disturbing the first.
 */
it('recovers a lost admission reply and routes equal invitation IDs by Team', async () => {
  // 1 — Only the existing Team is in the catalog at initialization.
  const teamId = 'existing';
  const otherTeamId = 'new';
  const catalog = env.SYSTEM_REPO.getByName('system');
  const team = { aggregateName: 'team', aggregateVersion: 2 };
  const registered = await catalog.registerAggregate({
    aggregateName: team.aggregateName,
    aggregateId: teamId,
  });
  expect(registered.result._tag).toBe('Success');
  await Effect.runPromise(api.initialize());

  // 2 — Drop the return trip after ServiceChain admits the invitation delta.
  const { binding, users: subscriber } = invitationSubscription(teamId);
  const admit = ServiceChain.prototype.admitAggregateSelection;
  const attempts: {
    props: Parameters<typeof admit>[0];
    assignment: { id: string; destinationIndex: number };
  }[] = [];
  vi.spyOn(
    ServiceChain.prototype,
    'admitAggregateSelection',
  ).mockImplementation(async function (this: ServiceChain, props) {
    const reply = await admit.call(this, props);
    if (
      reply.result._tag === 'Success' &&
      isEqual(props.binding, binding) &&
      props.inputs[0]?._tag === 'Delta' &&
      props.inputs[0].sourceIndex === 3
    ) {
      const assignment = reply.result.success[0]!;
      attempts.push({ props, assignment });
      if (attempts.length === 1) {
        throw new Error('Lost selection acknowledgement');
      }
    }
    return reply;
  });
  const invitationId = 'inv_offer';
  const userId = aliceFacts.identity.userId;
  const users = system.services.users.releases[1];
  const db = makeQueryDbVersion(users);
  const teamDb = makeQueryDbVersion(teamV2);
  const release = { serviceName: 'users', serviceVersion: 1 };
  const offers = api.executeServiceQuery({
    ...release,
    query: db.findMany(teamInvitationV1, { orderBy: { role: 'asc' } }),
  });
  const sourceOffer = (aggregateId: string) =>
    api.executeAggregateQuery({
      ...team,
      aggregateId,
      query: teamDb.findFirst(teamInvitationV1, {
        where: { id: { eq: invitationId } },
      }),
    });
  const originals = [];
  for (const [aggregateId, role] of [
    [otherTeamId, 'admin'],
    [teamId, 'member'],
  ] as const) {
    const owner = instance.getAggregateApi(teamV2, aggregateId);
    const { actors } = owner;
    expect(
      (await Effect.runPromise(owner.addTeamMember({ userId })))._tag,
    ).toBe('Success');
    expect(
      (await Effect.runPromise(owner.setTeamAdmin({ userId, admin: true })))
        ._tag,
    ).toBe('Success');
    const offered = await Effect.runPromise(
      actors.admin(aliceFacts).inviteMember({
        invitationId,
        targetUserId: 'user_bob',
        targetEmail: null,
        role,
      }),
    );
    expect(offered._tag).toBe('Success');
    const row = await Effect.runPromise(sourceOffer(aggregateId));
    if (!row) expect.fail('Missing source invitation for ' + aggregateId);
    const resource = { ...row, modelName: 'teamInvitation', version: 1 };
    expect(resource).toMatchObject({
      id: invitationId,
      status: 'pending',
      targetUserId: 'user_bob',
      requestedByUserId: userId,
      role,
    });
    originals.push({ aggregateId, resource });
    await expect
      .poll(() => Effect.runPromise(offers), { timeout: 8_000 })
      .toEqual(originals);
  }
  await expect.poll(() => attempts.length, { timeout: 12_000 }).toBe(2);
  expect(attempts[1]).toEqual(attempts[0]);

  const { props: first, assignment } = attempts[0]!;
  const { destinationIndex, id } = assignment;
  expect(assignment).toMatchObject({ binding, sourceIndex: 3 });
  const chain = Effect.runSync(getServiceChain({ key: subscriber }));
  await expect
    .poll(
      async () =>
        (await chain.getServiceCommand({ serviceIndex: destinationIndex }))
          .result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        id,
        serviceIndex: destinationIndex,
        origin: 'subscription',
        commandName: 'applySubscriptionDelta',
        publisherName: binding.aggregateName,
        publisherVersion: binding.aggregateVersion,
        sourceIndex: 3,
        payload: {
          subscription: binding.namespace,
          sourceAggregateId: binding.aggregateId,
        },
        admittedAt: expect.any(Date),
      },
    });

  // 3 — A forged subscription update must leave both offers and the next serviceIndex intact.
  const { result: command } = await chain.getServiceCommand({
    serviceIndex: destinationIndex,
  });
  if (
    command._tag !== 'Success' ||
    !command.success ||
    command.success.origin !== 'subscription'
  ) {
    throw new Error('Missing subscription update');
  }
  const { commandName, contractVersion, payload } = command.success;
  const direct = await chain.admitDirectCommand({
    command: {
      commandName,
      contractVersion,
      payload: JSON.stringify(payload),
      ...release,
      origin: 'direct',
    },
  });
  // Private contracts live on subscriptions, outside the direct command registry.
  expect(direct.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-contract-unavailable' },
  });
  const forged = await chain.admitAggregateSelection({
    ...first,
    source: { ...first.source, aggregateId: 'different' },
  });
  expect(forged.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'selection-binding-mismatch' },
  });
  const input = first.inputs[0];
  if (input?._tag !== 'Delta') {
    expect.fail('Missing invitation selection delta');
  }
  const [invitation] = input.changes.upserted;
  if (!invitation) expect.fail('Missing source invitation');
  for (const { name, patch } of [
    { name: 'undeclared field', patch: { undeclaredField: userId } },
    { name: 'invalid role', patch: { role: 'owner' } },
    { name: 'non-integer expiry', patch: { expiresAt: 'tomorrow' } },
    { name: 'non-text recipient', patch: { targetUserId: 42 } },
  ]) {
    const refused = await chain.admitAggregateSelection({
      ...first,
      inputs: [
        {
          _tag: 'Delta',
          previousSourceIndex: input.sourceIndex,
          sourceIndex: input.sourceIndex + 1,
          changes: { upserted: [{ ...invitation, ...patch }], deleted: [] },
        },
      ],
    });
    expect(refused.result, name).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'selection-binding-mismatch' },
    });
  }
  expect(
    (await chain.getServiceCommand({ serviceIndex: destinationIndex + 1 }))
      .result,
  ).toEqual({ _tag: 'Success', success: null });
  expect(await Effect.runPromise(offers)).toEqual(originals);

  // 4 — Authenticate both inboxes and check the two source addresses separately.
  const service = new ServiceApi({ systemName: system.name, ...release });
  const account = { actorName: 'account', actorVersion: 1 };
  const recipient = await service.admit({
    ...account,
    credentials: credentials(bob),
  });
  const sender = await service.admit({
    ...account,
    credentials: credentials(alice),
  });
  for (const { aggregateId, resource } of originals) {
    const { id } = whereSource(teamInvitationV1, {
      aggregateId,
      id: invitationId,
    });
    const request: Parameters<typeof recipient.readResource>[0] = {
      args: [{ modelName: teamInvitationV1.modelName, id: id.eq }],
      traceContext: null,
    };
    const { result } = await recipient.readResource(request);
    if (result._tag === 'Failure') {
      expect.fail(result.failure.code + ' ' + result.failure.message);
    }
    expect(result.success).toMatchObject({
      id: id.eq,
      status: 'pending',
      role: resource.role,
    });
    expect((await sender.readResource(request)).result).toEqual({
      _tag: 'Success',
      success: null,
    });
    const denied = await Effect.runPromise(
      instance
        .getAggregateApi(teamV2, aggregateId)
        .actors.invitee(aliceFacts)
        .acceptInvitation({ invitationId }),
    );
    expect(denied).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'invitation-unavailable' },
    });
    expect(await Effect.runPromise(sourceOffer(aggregateId))).toMatchObject({
      status: 'pending',
      respondedByUserId: null,
    });
  }
  expect(await Effect.runPromise(offers)).toEqual(originals);

  // 5 — Team commits the response directly. Users learns it through the subscription.
  const bobFacts = { identity: { userId: 'user_bob' }, claims: {} };
  const joined = await Effect.runPromise(
    instance
      .getAggregateApi(teamV2, teamId)
      .actors.invitee(bobFacts)
      .acceptInvitation({ invitationId }),
  );
  expect(joined._tag).toBe('Success');
  const accepted = {
    status: 'accepted',
    respondedByUserId: 'user_bob',
  };
  expect(await Effect.runPromise(sourceOffer(teamId))).toMatchObject(accepted);
  expect(await Effect.runPromise(sourceOffer(otherTeamId))).toMatchObject({
    status: 'pending',
    respondedByUserId: null,
  });
  await expect
    .poll(() => Effect.runPromise(offers), { timeout: 8_000 })
    .toMatchObject([
      originals[0],
      { aggregateId: teamId, resource: { id: invitationId, ...accepted } },
    ]);
  for (const aggregateId of [teamId, otherTeamId]) {
    const members = await Effect.runPromise(
      api.executeAggregateQuery({
        ...team,
        aggregateId,
        query: teamDb.findMany(teamV2.models.membership, {
          where: { userId: { eq: 'user_bob' } },
          columns: { userId: true },
        }),
      }),
    );
    expect(members).toEqual(
      aggregateId === teamId ? [{ userId: 'user_bob' }] : [],
    );
  }

  // 6 — Bob can still decide the other offer independently.
  const declined = await Effect.runPromise(
    instance
      .getAggregateApi(teamV2, otherTeamId)
      .actors.invitee(bobFacts)
      .declineInvitation({ invitationId }),
  );
  expect(declined._tag).toBe('Success');
  await expect
    .poll(() => Effect.runPromise(offers), { timeout: 8_000 })
    .toMatchObject([
      {
        aggregateId: otherTeamId,
        resource: {
          id: invitationId,
          status: 'declined',
          respondedByUserId: 'user_bob',
        },
      },
      { aggregateId: teamId, resource: { id: invitationId, ...accepted } },
    ]);
}, 30_000);

it('serves ready copies only to current members of the addressed Team', async () => {
  for (const [aggregateId, userId] of [
    ['uploads', 'user_alice'],
    ['other', 'user_bob'],
  ] as const) {
    const outcome = await Effect.runPromise(
      instance
        .getAggregateApi(teamV2, aggregateId)

        .addTeamMember({ userId }),
    );
    expect(outcome._tag).toBe('Success');
  }
  const longId = 'b'.repeat(128);
  for (const [assetId, cookie] of [
    ['alice.txt', alice],
    [longId, bob],
  ] as const) {
    const request = uploadRequest(cookie, assetId);
    const upload = await uploadPersonalAsset(request, app);
    expect(upload.status).toBe(201);
    expect(await upload.json()).toEqual({ assetId });
  }
  const team = instance.getAggregateApi(teamV2, 'uploads');
  const member = team.actors.member({
    identity: { userId: 'user_alice' },
    claims: {},
  });
  const messageId = 'msg_mixed';
  const sent = await Effect.runPromise(
    member.sendMessage({
      messageId,
      body: 'Two attachments',
      attachments: [{ assetId: 'alice.txt' }, { assetId: longId }],
    }),
  );
  expect(sent._tag).toBe('Success');
  const ready = 'mat_msg_mixed-0';
  const failed = 'mat_msg_mixed-1';
  const rows = await Effect.runPromise(
    team.queries.welcomeAttachments({ messageId }),
  );
  expect(rows).toEqual({
    _tag: 'Success',
    success: [
      { assetId: 'alice.txt', status: 'ready' },
      { assetId: longId, status: 'failed' },
    ],
  });
  expect(await files.head('teams/uploads/' + failed)).toBeNull();
  // The ready copy survives deletion. A late object cannot make a failed copy visible.
  await files.delete('originals/user_alice/alice.txt');
  await files.put('teams/uploads/' + failed, 'Late copy');
  await files.put('teams/other/' + ready, 'Unregistered copy');
  const response = await getTeamAttachment(
    ...download('uploads', ready, alice),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('text/plain');
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.text()).toBe('alice.txt');
  for (const [reason, denied] of [
    [
      'failed copy',
      await getTeamAttachment(...download('uploads', failed, alice)),
    ],
    [
      'original ID',
      await getTeamAttachment(...download('uploads', 'alice.txt', alice)),
    ],
    [
      'wrong member',
      await getTeamAttachment(...download('uploads', ready, bob)),
    ],
    ['wrong Team', await getTeamAttachment(...download('other', ready, bob))],
  ] as const) {
    expect(denied.status, reason).toBe(404);
    expect(denied.body).toBeNull();
    expect(denied.headers.get('Cache-Control')).toBe('private, no-store');
  }
  const removed = await Effect.runPromise(
    team.removeTeamMember({ userId: 'user_alice' }),
  );
  expect(removed._tag).toBe('Success');
  const chain = Effect.runSync(
    AggregateChain.getRepo({
      key: {
        systemId: getInstanceSystemId(),
        aggregateName: teamV2.name,
        aggregateId: 'uploads',
      },
    }),
  );
  const admittedThrough = await runInDurableObject(
    chain,
    ({ db, schema }) =>
      db.select().from(schema.commandProgress).get()!.admittedThroughIndex,
  );
  const refused = await Effect.runPromise(
    member
      .sendMessage({
        messageId: 'msg_revoked',
        body: 'After removal',
        attachments: [],
      })
      .pipe(Effect.flip),
  );
  expect(refused).toMatchObject({ code: 'session-access-revoked' });
  const next = await chain.getAggregateCommand({
    aggregateIndex: admittedThrough + 1,
  });
  expect(next.result).toEqual({ _tag: 'Success', success: null });
  const revoked = await getTeamAttachment(...download('uploads', ready, alice));
  expect(revoked.status).toBe(404);
  expect(revoked.body).toBeNull();
});

it('reports an unreachable Instance', async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new Error('Instance unavailable'));
  expect(
    (await getTeamAttachment(...download('red', 'unavailable', alice))).status,
  ).toBe(500);
});

it.each([
  ['/ws-aggregate-session-commands', 426],
  ['/api/teams/red/files/alice.txt', 400],
] as const)(
  'rejects ordinary Instance GET requests to %s',
  async (path, status) => {
    expect((await SELF.fetch(apiUrl + path)).status).toBe(status);
  },
);

async function readAfterMembership(aggregateId: string) {
  const history = await Effect.runPromise(
    getAggregateVersionChain({
      key: {
        systemId: getInstanceSystemId(),
        aggregateName: teamV2.name,
        aggregateVersion: teamV2.version,
        aggregateId,
      },
    }),
  );
  const { result } = await history.getEvaluatedCommandPage({ afterIndex: 1 });
  if (result._tag === 'Failure') expect.fail(result.failure.message);
  return result.success.rows;
}

/*
 * 1. Lose the reply after the Gateway finishes and check the SDK made one call.
 * 2. Retry explicitly and compare the effects of the two separate admissions.
 */
it('leaves the first HTTP send uncertain and creates no second message on explicit retry', async () => {
  const aggregateId = 'lost-reply';
  const team = instance.getAggregateApi(teamV2, aggregateId);
  const joined = await Effect.runPromise(
    team.addTeamMember({ userId: 'user_alice' }),
  );
  expect(joined._tag).toBe('Success');
  const member = team.actors.member(aliceFacts);
  const message = {
    messageId: 'msg_lost',
    body: 'Only once',
    attachments: [],
  } as const;
  // 1 — The client cannot tell whether the first call committed.
  const http = vi
    .mocked(fetch)
    .mockClear()
    .mockImplementationOnce(async (input, init) => {
      const response = await SELF.fetch(input, init);
      await response.text();
      throw new Error('lost reply');
    });
  const lost = await Effect.runPromise(
    Effect.exit(member.sendMessage(message)),
  );
  expect(lost).toMatchObject({
    _tag: 'Failure',
    cause: {
      reasons: [
        { _tag: 'Fail', error: { code: 'command-admission-uncertain' } },
      ],
    },
  });
  expect(http).toHaveBeenCalledTimes(1);
  // 2 — The retry gets a fresh command ID and creates no second message.
  const retried = await Effect.runPromise(member.sendMessage(message));
  expect(retried._tag).toBe('Success');
  // Direct execution can return the outcome while its publication is still pending.
  await expect.poll(() => readAfterMembership(aggregateId)).toHaveLength(2);
  const sends = await readAfterMembership(aggregateId);
  expect(sends).toMatchObject([
    {
      operations: [{ resourceId: 'msg_lost' }],
      outcome: { _tag: 'Success' },
    },
    { operations: [], outcome: retried },
  ]);
  expect(sends[0]!.id).not.toBe(sends[1]!.id);
});

function holdOwnershipRead(userId: string) {
  let checking = false;
  const release = Promise.withResolvers<void>();
  const issue = InstanceRouter.prototype.readAggregateApi;
  vi.spyOn(InstanceRouter.prototype, 'readAggregateApi').mockImplementation(
    async function (this: InstanceRouter, address, method, input) {
      if (address.aggregateName === 'user' && address.aggregateId === userId) {
        checking = true;
        await release.promise;
      }
      return issue.call(this, address, method, input);
    },
  );
  return { checking: () => checking, release: release.resolve };
}

/*
 * 1. Hold the copy at the User ownership read after the message commits.
 * 2. Drop the RPC socket and verify the Chain's waiter stops.
 * 3. Release the copy and verify one continuation completed.
 */
it('continues a committed Team copy after the foreground caller disconnects', async () => {
  const aggregateId = 'disconnect';
  const team = instance.getAggregateApi(teamV2, aggregateId);
  const userId = 'user_alice';
  const assetId = 'held.txt';
  const messageId = 'msg_disconnect';
  const joined = await Effect.runPromise(team.addTeamMember({ userId }));
  expect(joined._tag).toBe('Success');
  const upload = await uploadPersonalAsset(uploadRequest(alice, assetId), app);
  expect(upload.status).toBe(201);
  const response = await SELF.fetch(apiUrl, {
    headers: { Upgrade: 'websocket' },
  });
  const socket = response.webSocket;
  if (!socket) expect.fail('Expected the trusted Gateway socket');
  socket.accept();
  using gateway = newWebSocketRpcSession<ISystemGatewayRpc>(socket);
  using system = await gateway.getSystemApi({ zerospinSecretKey: secretKey });
  const waiter = vi.spyOn(AggregateChain.prototype, 'executeDirectCommand');
  const { checking, release } = holdOwnershipRead(userId);
  // 1 — A pending attachment proves a committed send before loss of the caller.
  const command = {
    origin: 'direct',
    aggregateName: teamV2.name,
    aggregateVersion: teamV2.version,
    aggregateId,
    commandName: 'sendMessage',
    contractVersion: 2,
    payload: Effect.runSync(
      encodePayload(teamV2.contracts.sendMessage, {
        version: 2,
        payload: {
          messageId,
          senderUserId: userId,
          body: 'Disconnect',
          attachments: [{ assetId }],
        },
      }),
    ),
  } as const;
  const call = Promise.allSettled([
    system.executeSystemAggregateCommand({
      args: [{ command }],
      traceContext: null,
    }),
  ]);
  try {
    await vi.waitUntil(checking, 10000);
    expect(
      await Effect.runPromise(team.queries.welcomeAttachments({ messageId })),
    ).toMatchObject({ success: [{ assetId, status: 'pending' }] });
    // 2 — Losing this wait must not cancel the durable copy.
    socket.close(1000, 'caller disconnected');
    expect(await call).toMatchObject([{ status: 'rejected' }]);
    await expect(waiter.mock.results[0]?.value).resolves.toMatchObject({
      result: {
        _tag: 'Failure',
        failure: { code: 'foreground-caller-disconnected' },
      },
    });
  } finally {
    release();
    socket.close();
  }
  // 3 — One external operation and one completion survive the disconnect.
  await expect
    .poll(
      () => Effect.runPromise(team.queries.welcomeAttachments({ messageId })),
      { timeout: 10000 },
    )
    .toMatchObject({ success: [{ assetId, status: 'ready' }] });
  expect(await readAfterMembership(aggregateId)).toMatchObject([
    {
      commandName: 'sendMessage',
      operations: [
        { resourceId: messageId },
        { resourceId: 'mat_msg_disconnect-0' },
        { operationName: 'external' },
      ],
    },
    {
      commandName: 'finishAttachment',
      operations: [{ resourceId: 'mat_msg_disconnect-0' }],
    },
  ]);
}, 30000);

it('finishes a committed message copy after the sender leaves the Team', async () => {
  const teamId = 'departure';
  const userId = 'user_alice';
  const assetId = 'before-departure';
  const team = instance.getAggregateApi(teamV2, teamId);
  const joined = await Effect.runPromise(team.addTeamMember({ userId }));
  expect(joined._tag).toBe('Success');
  const upload = await uploadPersonalAsset(uploadRequest(alice, assetId), app);
  expect(upload.status).toBe(201);

  const { checking, release } = holdOwnershipRead(userId);
  const messageId = 'msg_departure';
  const sent = Effect.runPromise(
    team.sendMessage({
      messageId,
      senderUserId: userId,
      body: 'Before leaving',
      attachments: [{ assetId }],
    }),
  );
  try {
    await vi.waitUntil(checking);
    const result = await Effect.runPromise(
      team.queries.welcomeAttachments({ messageId }),
    );
    expect(result).toMatchObject({ success: [{ assetId, status: 'pending' }] });
    const removed = await Effect.runPromise(team.removeTeamMember({ userId }));
    expect(removed._tag).toBe('Success');
  } finally {
    release();
  }
  expect((await sent)._tag).toBe('Success');
  const result = await Effect.runPromise(
    team.queries.welcomeAttachments({ messageId }),
  );
  expect(result).toMatchObject({ success: [{ assetId, status: 'ready' }] });
  const denied = await Effect.runPromise(
    team.queries.findMemberAttachment({
      userId,
      assetId: 'mat_msg_departure-0',
    }),
  );
  expect(denied).toEqual({
    _tag: 'Failure',
    failure: 'team-member-not-found',
  });
});

it('reports the failed welcome file after foreground continuations and retains the successful send', async () => {
  await files.put('teams/red/mat_msg_welcome-1', 'Conflicting source', {
    customMetadata: { source: 'originals/another/file' },
  });
  vi.stubEnv('TEAM_RED_CLERK_USER_ID', 'user_alice');
  vi.stubEnv('TEAM_BLUE_CLERK_USER_ID', 'user_bob');
  // workerd provides the real fixture bucket. The two Node filesystem reads supply its sample files.
  vi.doMock('@zerospin/media-library/local', () => ({
    localMediaLibraryStorage: () => app.storage,
  }));
  vi.doMock('node:fs', () => ({
    openAsBlob: async (file: URL) =>
      new Blob([
        file.pathname.endsWith('.txt')
          ? 'Hello Team'
          : new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      ]),
  }));
  try {
    // oxlint-disable-next-line eslint/no-restricted-imports -- Run the actual CLI seed program in the workerd fixture.
    const { seeds } =
      await import('../../../../examples/team-chatroom/src/zerospin/seedTeams.ts');
    await expect(Effect.runPromise(seeds(instance))).rejects.toThrow(
      'Welcome attachment is not ready: sample.png',
    );
    const rows = await Effect.runPromise(
      instance
        .getAggregateApi(teamV2, 'red')
        .queries.welcomeAttachments({ messageId: 'msg_welcome' }),
    );
    expect(rows).toEqual({
      _tag: 'Success',
      success: [
        { assetId: 'sample.txt', status: 'ready' },
        { assetId: 'sample.png', status: 'failed' },
      ],
    });
    const history = await Effect.runPromise(
      getAggregateVersionChain({
        key: {
          systemId: getInstanceSystemId(),
          aggregateName: teamV2.name,
          aggregateVersion: teamV2.version,
          aggregateId: 'red',
        },
      }),
    );
    const { result } = await history.getEvaluatedCommandPage({ afterIndex: 0 });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    const sent = result.success.rows.find(
      row => row.commandName === 'sendMessage',
    );
    expect(sent).toMatchObject({
      contractVersion: 2,
      outcome: { _tag: 'Success' },
    });
  } finally {
    vi.doUnmock('node:fs');
    vi.doUnmock('@zerospin/media-library/local');
    vi.unstubAllEnvs();
  }
});

const member = teamV2.actors.member;
const owner = {
  aggregateName: teamV2.name,
  aggregateVersion: teamV2.version,
  actorName: member.name,
  actorVersion: member.version,
};
const memberApi = new AggregateApi({ systemName: 'team-chatroom', ...owner });
const sessionName = 'team';
const sessionRequest = {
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
};
const snapshotRequest: { args: [{ nodeId: null }]; traceContext: null } = {
  args: [{ nodeId: null }],
  traceContext: null,
};
const ticketRequest: { args: []; traceContext: null } = {
  args: [],
  traceContext: null,
};

function credentials(cookie: string) {
  const token = /^__session[^=]*=([^;]+)/u.exec(cookie)?.[1];
  if (!token) throw new Error('Expected a Clerk session token');
  return { token };
}

it.each([
  ['expired sessions', expired, 'aggregate-authentication-failed'],
  ['non-members', bob, 'session-access-revoked'],
] as const)(
  'withholds snapshots and socket tickets for %s',
  async (_, cookie, code) => {
    const access = await memberApi.authenticate({
      aggregateId: 'private',
      credentials: credentials(cookie),
    });
    const session = await access.openSession(sessionRequest);
    for (const { result } of [
      await session.getSnapshot(snapshotRequest),
      await session.createWebSocketTicket(ticketRequest),
    ]) {
      expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
      expect(result).not.toHaveProperty('success');
    }
  },
);

it('activates one ordered Member feed before the first Session and resumes after withdrawal', async () => {
  const aggregateId = 'member-activation';
  const key = { systemId: getInstanceSystemId(), ...owner, aggregateId };
  const userId = 'user_bob';
  const actor = env.TEAM_MEMBER_ACTOR_REPO.getByName(
    Effect.runSync(
      aggregateActorVersionRepoNameUtils.makeName({
        ...key,
        identity: { userId },
      }),
    ),
  );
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

  const access = await memberApi.authenticate({
    aggregateId,
    credentials: credentials(bob),
  });
  const session = await access.openSession(sessionRequest);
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

it('rejects a stale grant and a forged sender before admitting the verified member', async () => {
  const aggregateId = 'actor-team';
  const membership = await Effect.runPromise(
    instance
      .getAggregateApi(teamV2, aggregateId)

      .addTeamMember({ userId: 'user_alice' }),
  );
  expect(membership._tag).toBe('Success');
  const access = await memberApi.authenticate({
    aggregateId,
    credentials: credentials(alice),
  });
  const nodeId = 'node_signed_in_alice';
  const { session, snapshot } = await vi.waitUntil(async () => {
    const session = await access.openSession(sessionRequest);
    const { result } = await session.getSnapshot({
      args: [{ nodeId }],
      traceContext: null,
    });
    if (result._tag === 'Success') return { session, snapshot: result.success };
    if (result.failure.code !== 'actor-initializing') {
      throw new Error(result.failure.message);
    }
  }, 10000);
  const { aggregateIndex, claims, dispositionChainHash, resolvedThrough } =
    snapshot;
  expect(claims.identity).toMatchObject({ userId: 'user_alice' });
  const { result } = await session.createWebSocketTicket(ticketRequest);
  if (result._tag === 'Failure') expect.fail(result.failure.message);
  const ticket = encodeURIComponent(result.success.ticket);
  const response = await SELF.fetch(
    `${apiUrl}/ws-aggregate-session-commands?ticket=${ticket}`,
    { headers: { Upgrade: 'websocket' } },
  );
  const socket = response.webSocket;
  if (!socket) expect.fail('WebSocket upgrade failed: ' + response.status);
  const decode = Schema.decodeUnknownSync(
    Schema.fromJsonString(AggregateSocketServerMessageSchema),
  );
  const frames: (typeof AggregateSocketServerMessageSchema.Type)[] = [];
  socket.addEventListener('message', event => {
    frames.push(decode(event.data));
  });
  socket.accept();
  try {
    await vi.waitUntil(() => frames.some(f => f.type === 'ready'), 10000);
    socket.send(
      JSON.stringify({
        type: 'resume',
        nodeId,
        aggregateIndex,
        dispositionChainHash,
        outcomeIndex: resolvedThrough,
      }),
    );
    await expect.poll(() => frames.at(-1)?.type).toBe('replay-complete');
    const command = {
      ...owner,
      aggregateId,
      claims,
      sessionName,
      nodeId,
      sessionId: 'sesn_writer',
      sessionIndex: 1,
      pushIndex: 1,
      commandName: 'sendMessage',
      contractVersion: 2,
      payload: Effect.runSync(
        encodePayload(member.contracts.sendMessage, {
          version: 2,
          payload: {
            messageId: 'msg_alice_actor',
            body: 'From Alice',
            attachments: [],
            senderUserId: 'user_alice',
          },
        }),
      ),
    };
    const push = { type: 'pushAggregateCommand', command };
    socket.send(
      JSON.stringify({ ...push, command: { ...command, contractVersion: 1 } }),
    );
    await expect
      .poll(() => frames.at(-1))
      .toMatchObject({
        type: 'aggregateCommandAdmissionFailed',
        pushIndex: 1,
        failure: { code: 'aggregate-session-command-contract-unavailable' },
      });
    socket.send(
      JSON.stringify({
        ...push,
        command: {
          ...command,
          payload: command.payload.replace('user_alice', 'user_bob'),
        },
      }),
    );
    await expect
      .poll(() => frames.at(-1))
      .toMatchObject({
        type: 'aggregateCommandAdmissionFailed',
        pushIndex: 1,
        failure: { code: 'aggregate-session-command-identity-mismatch' },
      });
    const key = {
      systemId: getInstanceSystemId(),
      aggregateName: owner.aggregateName,
      aggregateId,
    };
    const chain = Effect.runSync(AggregateChain.getRepo({ key }));
    const next = await chain.getAggregateCommand({
      aggregateIndex: aggregateIndex + 1,
    });
    expect(next.result).toEqual({ _tag: 'Success', success: null });
    socket.send(JSON.stringify(push));
    await expect
      .poll(() =>
        frames.find(frame => frame.type === 'aggregateCommandAdmission'),
      )
      .toMatchObject({
        admission: {
          _tag: 'Admitted',
          id: expect.stringMatching(/^cmd_team_/),
        },
        pushIndex: 1,
      });
    await expect
      .poll(async () => {
        const { result } = await session.getSnapshot({
          args: [{ nodeId }],
          traceContext: null,
        });
        if (result._tag === 'Success') {
          return result.success.resources.find(
            row => row.id === 'msg_alice_actor',
          );
        }
      })
      .toMatchObject({ id: 'msg_alice_actor', senderUserId: 'user_alice' });
  } finally {
    socket.close();
  }
});

it('keeps the exact Team publisher open while Users subscribes', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const release = { aggregateName: 'team', aggregateVersion: 2 };
  expect((await catalog.retireRelease(release)).result).toMatchObject({
    _tag: 'Success',
    success: {
      status: 'blocked',
      release,
      blockers: expect.arrayContaining([
        {
          status: 'dependency',
          source: { serviceName: 'users', serviceVersion: 1 },
          caller: 'invitationPublisher',
          binding: 'subscription',
          release,
        },
      ]),
    },
  });
  const aggregateId = 'protected-publisher';
  const owner = instance.getAggregateApi(teamV2, aggregateId);
  const userId = 'user_alice';
  expect(
    await Effect.runPromise(owner.addTeamMember({ userId })),
  ).toMatchObject({
    _tag: 'Success',
  });
  const rows = await Effect.runPromise(
    api.executeAggregateQuery({
      ...release,
      aggregateId,
      query: makeQueryDbVersion(teamV2).findMany(teamV2.models.membership),
    }),
  );
  expect(rows).toEqual(
    expect.arrayContaining([expect.objectContaining({ userId })]),
  );
});

it('starts only the release with a subscriber when initializing a dormant Team', async () => {
  const aggregateId = 'dormant';
  const catalog = env.SYSTEM_REPO.getByName('system');
  for (const aggregateName of ['team', 'user']) {
    const registration = await catalog.registerAggregate({
      aggregateName,
      aggregateId,
    });
    expect(registration.result._tag).toBe('Success');
  }

  // Inspect registrations without opening a Team Session or querying the release.
  await Effect.runPromise(api.initialize());
  const registrations = await Effect.runPromise(
    api.getRepoRegistrations({ repoType: 'AggregateVersionRepo' }),
  );
  const repos = registrations.map(({ repoName }) =>
    Effect.runSync(aggregateVersionRepoNameUtils.parseName(repoName)),
  );
  expect(repos.filter(repo => repo.aggregateId === aggregateId)).toEqual([
    {
      systemId: getInstanceSystemId(),
      aggregateId,
      aggregateName: 'team',
      aggregateVersion: 2,
    },
  ]);
});

/*
 * 1. Register a new Team while holding the SystemRepo alarm.
 * 2. Evict SystemRepo and resume the enrollment at zero.
 * 3. Observe an invitation and its revocation in Users.
 */
it('recovers enrollment for a new Team after SystemRepo eviction and delivers later invitations', async () => {
  // 1 — The registration must persist the pending enrollment.
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (_, state) => {
    const setAlarm = state.storage.setAlarm.bind(state.storage);
    vi.spyOn(state.storage, 'setAlarm').mockImplementation(() =>
      setAlarm(Date.UTC(2100, 0)),
    );
  });

  const { team, binding } = invitationSubscription('new-team');
  const owner = instance.getAggregateApi(teamV2, team.aggregateId);
  const { actors } = owner;
  const userId = aliceFacts.identity.userId;
  expect((await Effect.runPromise(owner.addTeamMember({ userId })))._tag).toBe(
    'Success',
  );

  // Registration completed before the enrollment alarm could run.
  const source = await Effect.runPromise(
    getAggregateVersionRepo({ key: team }),
  );
  const subscriptions = async () =>
    (await source.getRepoTableRows({ tableName: 'subscriptions' })).result;
  expect(await subscriptions()).toMatchObject({
    _tag: 'Success',
    success: { rows: [] },
  });

  // The first membership command advanced the publisher even though the
  // selected invitations are empty. Freeze that position during enrollment.
  expect(
    (await source.getRepoTableRows({ tableName: 'materializationHead' }))
      .result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ aggregateIndex: 1 }] },
  });

  // 2 — No new command drives initialization.
  await evictDurableObject(catalog);
  expect(await runDurableObjectAlarm(catalog)).toBe(true);
  await expect.poll(subscriptions, { timeout: 8_000 }).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ ...binding, enrolledAt: 1, acknowledgedIndex: 1 }] },
  });

  // 3 — The same subscription delivers subsequent changes.
  expect(
    (await Effect.runPromise(owner.setTeamAdmin({ userId, admin: true })))._tag,
  ).toBe('Success');
  const invitationId = 'inv_new_team';
  const offered = await Effect.runPromise(
    actors.admin(aliceFacts).inviteMember({
      invitationId,
      targetUserId: 'user_bob',
      targetEmail: null,
      role: 'member',
    }),
  );
  expect(offered._tag).toBe('Success');
  const users = system.services.users.releases[1];
  const db = makeQueryDbVersion(users);
  const offers = api.executeServiceQuery({
    serviceName: 'users',
    serviceVersion: 1,
    query: db.findMany(teamInvitationV1, {
      where: whereSource(teamInvitationV1, {
        aggregateId: team.aggregateId,
        id: invitationId,
      }),
    }),
  });
  await expect
    .poll(() => Effect.runPromise(offers), { timeout: 8_000 })
    .toMatchObject([
      {
        aggregateId: team.aggregateId,
        resource: { id: invitationId, status: 'pending' },
      },
    ]);
  const revoked = await Effect.runPromise(
    actors.admin(aliceFacts).revokeInvitation({ invitationId }),
  );
  expect(revoked._tag).toBe('Success');
  await expect
    .poll(() => Effect.runPromise(offers), { timeout: 8_000 })
    .toMatchObject([
      {
        aggregateId: team.aggregateId,
        resource: { id: invitationId, status: 'revoked' },
      },
    ]);
}, 25_000);

function invitationSubscription(aggregateId: string) {
  const systemId = getInstanceSystemId();
  const team = {
    systemId,
    aggregateId,
    aggregateName: 'team',
    aggregateVersion: 2,
  };
  const users = { systemId, serviceName: 'users', serviceVersion: 1 };
  const binding = {
    ...team,
    ...users,
    actorName: 'invitationPublisher',
    actorVersion: 1,
    namespace: 'invitationPublisher',
  };
  return { team, users, binding };
}

const refusedCatchups = [
  {
    reason: 'a caller-supplied through field',
    systemId: getInstanceSystemId(),
    extra: { through: 0 },
    code: 'selection-binding-invalid',
  },
  {
    reason: 'a cross-System subscriber',
    systemId: 'sys_other',
    extra: {},
    code: 'selection-binding-mismatch',
  },
];

it.each(refusedCatchups)(
  'AggregateVersionRepo.catchupSelection rejects $reason before activating the Team',
  async ({ systemId, extra, code }) => {
    const { team, users, binding } = invitationSubscription('refused-' + code);
    const repo = await Effect.runPromise(
      getAggregateVersionRepo({ key: team }),
    );
    const delivery = vi.spyOn(
      ServiceChain.prototype,
      'admitAggregateSelection',
    );
    const { result } = await repo.catchupSelection({
      subscriber: { ...users, systemId },
      binding,
      ...extra,
    });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(delivery).not.toHaveBeenCalledWith(
      expect.objectContaining({ source: team }),
    );
    const registrations = await Effect.runPromise(
      api.getRepoRegistrations({ repoType: 'AggregateVersionRepo' }),
    );
    expect(registrations.map(row => row.repoName)).not.toContain(
      Effect.runSync(aggregateVersionRepoNameUtils.makeName(team)),
    );
  },
);

it.each(refusedCatchups)(
  'ServiceVersionRepo.catchupSelection rejects $reason before looking up the Team',
  async ({ systemId, extra, code }) => {
    const { team, users, binding } = invitationSubscription(
      'subscriber-' + code,
    );
    const repo = await Effect.runPromise(getServiceVersionRepo({ key: users }));
    // Users is already running and this Team has no reverse subscription.
    const lookup = vi.spyOn(SystemRepo.prototype, 'getAcceptedSystemSpec');
    const delivery = vi.spyOn(
      AggregateChain.prototype,
      'admitServiceSelection',
    );
    const { result } = await repo.catchupSelection({
      subscriber: { ...team, systemId },
      binding,
      ...extra,
    });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(lookup).not.toHaveBeenCalledWith({
      aggregateName: team.aggregateName,
      aggregateVersion: team.aggregateVersion,
    });
    expect(delivery).not.toHaveBeenCalledWith(
      expect.objectContaining({ binding }),
    );
    expect(
      (await repo.getRepoTableRows({ tableName: 'subscriptions' })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { rows: [] },
    });
  },
);

it('AggregateVersionRepo.catchupSelection disconnects one caller while Users admits the empty selection once', async () => {
  const { team, users, binding } = invitationSubscription('empty-directory');
  const repo = await Effect.runPromise(getAggregateVersionRepo({ key: team }));
  const subscription = { subscriber: users, binding };
  const admit = ServiceChain.prototype.admitAggregateSelection;
  const release = Promise.withResolvers<void>();
  const offers: Parameters<typeof admit>[0][] = [];
  vi.spyOn(
    ServiceChain.prototype,
    'admitAggregateSelection',
  ).mockImplementation(async function (this: ServiceChain, props) {
    if (props.source.aggregateId === team.aggregateId) {
      offers.push(props);
      await release.promise;
    }
    return admit.call(this, props);
  });
  const controller = new AbortController();
  using caller = makeCallerLifetime(controller.signal);
  const enrollment = await repo.subscribeSelection(subscription);
  expect(enrollment.result._tag).toBe('Success');
  const disconnected = repo.catchupSelection(subscription, caller.stream);
  const remaining = repo.catchupSelection(subscription);
  const first = Promise.race([disconnected, remaining]);
  try {
    await expect.poll(() => offers).toHaveLength(1);
    controller.abort();
    expect((await first).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'foreground-caller-disconnected' },
    });
  } finally {
    release.resolve();
  }
  expect((await remaining).result).toEqual({ _tag: 'Success', success: 0 });
  expect(offers).toEqual([
    {
      source: team,
      binding,
      inputs: [
        {
          _tag: 'Initial',
          previousEndCommandId: null,
          sourceIndex: 0,
          changes: { upserted: [], deleted: [] },
        },
      ],
    },
  ]);
  expect(
    (await repo.getRepoTableRows({ tableName: 'subscriptions' })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ ...binding, enrolledAt: 0, acknowledgedIndex: 0 }] },
  });
});

it.each([
  {
    reason: 'a different System',
    source: { systemId: 'sys_other' },
    declaration: {},
  },
  { reason: 'another Team', source: { aggregateId: 'blue' }, declaration: {} },
  {
    reason: 'another source release',
    source: { aggregateVersion: 1 },
    declaration: { aggregateVersion: 1 },
  },
  {
    reason: 'a signed-in Actor',
    source: {},
    declaration: { actorName: 'member', actorVersion: 2 },
  },
  {
    reason: 'an undeclared namespace',
    source: {},
    declaration: { namespace: 'unlisted' },
  },
])(
  'ServiceChain withholds Team assignments for $reason',
  async ({ source, declaration }) => {
    const { team, users, binding } = invitationSubscription('assignment-check');
    const chain = Effect.runSync(getServiceChain({ key: users }));
    const admitted = await chain.admitAggregateSelection({
      source: team,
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
    if (admitted.result._tag !== 'Success') {
      throw new Error('Missing Team assignment');
    }
    const { id, destinationIndex, sourceIndex } = admitted.result.success[0]!;
    const { result } = await chain.getAggregateSelectionAssignments({
      source: { ...team, ...source },
      binding: { ...binding, ...declaration },
      through: 0,
    });
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'selection-binding-mismatch' },
    });
    expect(result).not.toHaveProperty('success');
    expect(
      (
        await chain.getAggregateSelectionAssignments({
          source: team,
          binding,
          through: 0,
        })
      ).result,
    ).toEqual({
      _tag: 'Success',
      success: [{ id, destinationIndex, sourceIndex }],
    });
  },
);

it.each(['getServiceSelectionAssignments', 'admitServiceSelection'] as const)(
  'AggregateChain.%s refuses an undeclared reverse subscription without registering the Team',
  async method => {
    const { team, users, binding } = invitationSubscription(
      'reverse-' + method,
    );
    const chain = Effect.runSync(AggregateChain.getRepo({ key: team }));
    const request = { source: users, binding };
    const { result } =
      method === 'getServiceSelectionAssignments'
        ? await chain.getServiceSelectionAssignments({ ...request, through: 0 })
        : await chain.admitServiceSelection({
            ...request,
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
    const catalog = exports.SystemRepo.getByName('system');
    expect((await catalog.hasAggregate(team)).result).toEqual({
      _tag: 'Success',
      success: false,
    });
  },
);
