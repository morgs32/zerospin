import { assert, expect, it } from '@effect/vitest';
import * as sdk from '@zerospin/sdk';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as TestClock from 'effect/testing/TestClock';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the example’s own releases and substitute its Clerk provider. */
import { VerifiedEmailProvider } from '../src/zerospin/contracts/readVerifiedEmailsV1.ts';
import { invitationActionV1 } from '../src/zerospin/models/invitationActionV1.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

const team = {
  aggregateId: 'red',
  aggregateName: 'team',
  aggregateVersion: 2,
} as const;
const users = { serviceName: 'users', serviceVersion: 1 } as const;
const provision = {
  ...team,
  kind: 'actor',
  origin: 'system',
  actorName: 'system',
  actorVersion: 2,
  contractVersion: 1,
} as const;
const admin = {
  ...team,
  kind: 'actor',
  origin: 'session',
  actorName: 'admin',
  actorVersion: 1,
  contractVersion: 1,
  claims: {
    aggregateId: 'red',
    identity: { userId: 'alice' },
    claims: {},
    projection: { userId: 'alice' },
    identityBindings: teamV2.actors.admin.identityBindings,
  },
  nodeId: 'node_alice',
  sessionId: 'sesn_alice',
  sessionName: 'admin',
} as const;
const account = {
  ...users,
  kind: 'actor',
  origin: 'session',
  actorName: 'account',
  actorVersion: 1,
  contractVersion: 1,
  claims: { identity: { userId: 'bob' }, claims: {} },
  nodeId: 'node_bob',
  sessionId: 'sesn_bob',
  sessionName: 'users',
} as const;
const offer = {
  invitationId: 'inv_offer',
  requestedByUserId: 'alice',
  targetEmail: 'bob@example.org',
  targetUserId: null,
  role: 'member',
} as const;
const invite = {
  ...admin,
  commandName: 'inviteMember',
  id: 'cmd_offer',
  sessionIndex: 1,
  pushIndex: 1,
  payload: offer,
} as const;
const refresh = {
  ...account,
  commandName: 'refreshInvitations',
  id: 'cmd_refresh',
  sessionIndex: 1,
  pushIndex: 1,
  payload: { userId: 'bob' },
} as const;
const teamDb = sdk.makeQueryDbVersion({ models: teamV2.models });
const usersDb = sdk.makeQueryDbVersion({ models: usersV1.models });
const members = {
  ...team,
  query: teamDb.findMany(membershipV1, { where: { userId: { eq: 'bob' } } }),
};
const addresses = {
  ...users,
  query: usersDb.findMany(usersV1.models.address),
};
const offers = {
  ...users,
  query: usersDb.findMany(usersV1.subscriptions.teamInvitations.teamInvitation),
};
const direct = {
  ...invite,
  payload: { ...offer, targetEmail: null, targetUserId: 'bob' },
} as const;
const actions = { ...users, query: usersDb.findMany(invitationActionV1) };
const responses = { ...account, commandName: 'respondToInvitation' } as const;
const decision = {
  action: 'accept',
  userId: 'bob',
  actionId: 'iva_join',
  invitationId: offer.invitationId,
} as const;
const accept = { ...decision, teamId: 'red' } as const;

const setup = Effect.gen(function* () {
  const emails: string[] = [];
  const harness = yield* makeSystemHarness({
    system,
    layer: () =>
      Layer.succeed(VerifiedEmailProvider, {
        read: () => Effect.succeed([...emails]),
      }),
  });
  yield* harness.push({
    ...provision,
    id: 'cmd_member',
    commandName: 'addTeamMember',
    payload: { userId: 'alice' },
  });
  yield* harness.push({
    ...provision,
    id: 'cmd_admin',
    commandName: 'setTeamAdmin',
    payload: { userId: 'alice', admin: true },
  });
  return { ...harness, emails };
});

it.effect(
  'lets a later verified recipient join only after Team applies the response',
  () =>
    Effect.gen(function* () {
      const { push, flush, systemApi, emails } = yield* setup;
      yield* push(invite);
      yield* flush();
      const [row] = yield* systemApi.executeServiceQuery(offers);
      assert.isDefined(row);
      expect(row).toMatchObject({
        aggregateId: 'red',
        resource: {
          id: 'inv_offer',
          targetEmail: 'bob@example.org',
          requestedByUserId: 'alice',
          responseActionId: null,
          status: 'pending',
        },
      });
      expect(yield* systemApi.executeServiceQuery(addresses)).toEqual([]);
      emails.push('BOB@example.org');
      yield* push(refresh);
      yield* flush();
      yield* push({
        ...responses,
        id: 'cmd_accept',
        sessionIndex: 2,
        pushIndex: 2,
        payload: accept,
      });
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
      expect(yield* systemApi.executeServiceQuery(actions)).toMatchObject([
        { status: 'verifying' },
      ]);
      yield* flush();
      expect(yield* systemApi.executeServiceQuery(actions)).toMatchObject([
        { status: 'accepted' },
      ]);
      expect(yield* systemApi.executeAggregateQuery(members)).toMatchObject([
        { userId: 'bob' },
      ]);
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        { resource: { status: 'accepted', respondedByUserId: 'bob' } },
      ]);
      emails.length = 0;
      yield* push({ ...refresh, id: 'cmd_remove', pushIndex: 3 });
      yield* flush();
      // Repeating the same action can still read Bob's prior response without the email.
      yield* push({
        ...responses,
        id: 'cmd_again',
        sessionIndex: 4,
        pushIndex: 4,
        payload: accept,
      });
      expect(yield* systemApi.executeServiceQuery(actions)).toHaveLength(1);
    }),
);

it.effect(
  'denies an invitation from a demoted administrator before sending any invitation',
  () =>
    Effect.gen(function* () {
      const { push, flush, systemApi } = yield* setup;
      yield* push({
        ...provision,
        id: 'cmd_demote',
        commandName: 'setTeamAdmin',
        payload: { userId: 'alice', admin: false },
      });
      const denied = yield* Effect.exit(push(invite));
      expect(Exit.findErrorOption(denied)).toMatchObject({
        value: { code: 'session-access-revoked' },
      });
      yield* flush();
      expect(yield* systemApi.executeServiceQuery(offers)).toEqual([]);
    }),
);

it.effect(
  'a forwarded ID cannot claim an email offer, and removal of verification prevents dispatch',
  () =>
    Effect.gen(function* () {
      const { push, flush, systemApi, emails } = yield* setup;
      yield* push(invite);
      yield* flush();
      const hidden = yield* Effect.exit(
        push({
          ...responses,
          id: 'cmd_early',
          sessionIndex: 1,
          pushIndex: 1,
          payload: accept,
        }),
      );
      expect(Exit.findErrorOption(hidden)).toMatchObject({
        value: { code: 'invitation-unavailable' },
      });
      expect(yield* systemApi.executeServiceQuery(actions)).toEqual([]);
      emails.push('bob@example.org');
      yield* push({ ...refresh, pushIndex: 2 });
      yield* flush();
      yield* push({
        ...responses,
        id: 'cmd_accept',
        sessionIndex: 3,
        pushIndex: 3,
        payload: accept,
      });
      // Clerk loses the address between the account selection and the fresh response check.
      emails.length = 0;
      yield* flush();
      expect(yield* systemApi.executeServiceQuery(actions)).toMatchObject([
        { status: 'refused' },
      ]);
      const retry = yield* Effect.exit(
        push({
          ...responses,
          id: 'cmd_retry',
          sessionIndex: 4,
          pushIndex: 4,
          payload: { ...accept, actionId: 'iva_again' },
        }),
      );
      expect(Exit.findErrorOption(retry)).toMatchObject({
        value: { code: 'invitation-unavailable' },
      });
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        { resource: { status: 'pending' } },
      ]);
    }),
);

it.effect.each(['revoked', 'expired'] as const)(
  'refuses a pending acceptance when the offer is %s in transit',
  reason =>
    Effect.gen(function* () {
      const { push, flush, systemApi } = yield* setup;
      yield* push(direct);
      yield* flush();
      yield* push({
        ...responses,
        id: 'cmd_accept',
        sessionIndex: 1,
        pushIndex: 1,
        payload: accept,
      });
      expect(yield* systemApi.executeServiceQuery(actions)).toMatchObject([
        { status: 'pending' },
      ]);
      if (reason === 'revoked') {
        yield* push({
          ...admin,
          id: 'cmd_revoke',
          commandName: 'revokeInvitation',
          sessionIndex: 2,
          pushIndex: 2,
          payload: {
            requestedByUserId: 'alice',
            invitationId: offer.invitationId,
          },
        });
      } else {
        yield* TestClock.adjust('7 days');
      }
      yield* flush();
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
      expect(yield* systemApi.executeServiceQuery(actions)).toMatchObject([
        { status: 'refused' },
      ]);
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        { resource: { status: reason === 'revoked' ? 'revoked' : 'pending' } },
      ]);
    }),
);

it.effect(
  'lets a direct recipient decline without email verification or membership',
  () =>
    Effect.gen(function* () {
      const { push, flush, systemApi } = yield* setup;
      yield* push(direct);
      yield* flush();
      yield* push({
        ...responses,
        id: 'cmd_decline',
        sessionIndex: 1,
        pushIndex: 1,
        payload: { ...accept, action: 'decline' },
      });
      yield* flush();
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        { resource: { status: 'declined', respondedByUserId: 'bob' } },
      ]);
      expect(yield* systemApi.executeServiceQuery(actions)).toMatchObject([
        { status: 'declined' },
      ]);
    }),
);

it.effect('keeps equal invitation IDs from different Teams separate', () =>
  Effect.gen(function* () {
    const { push, flush, systemApi } = yield* setup;
    yield* push(direct);
    yield* push({
      ...provision,
      aggregateId: 'blue',
      id: 'cmd_member_blue',
      commandName: 'addTeamMember',
      payload: { userId: 'alice' },
    });
    yield* push({
      ...provision,
      aggregateId: 'blue',
      id: 'cmd_admin_blue',
      commandName: 'setTeamAdmin',
      payload: { userId: 'alice', admin: true },
    });
    yield* push({
      ...direct,
      id: 'cmd_offer_blue',
      aggregateId: 'blue',
      claims: { ...admin.claims, aggregateId: 'blue' },
      nodeId: 'node_blue',
      payload: { ...direct.payload, role: 'admin' },
    });
    // Delivery time must not replace either invitation's source timestamps.
    yield* TestClock.adjust('1 second');
    yield* flush();
    const rows = yield* systemApi.executeServiceQuery(offers);
    expect(rows).toHaveLength(2);
    for (const aggregateId of ['red', 'blue']) {
      const source = yield* systemApi.executeAggregateQuery({
        ...team,
        aggregateId,
        query: teamDb.findFirst(teamV2.models.teamInvitation),
      });
      expect(source).toMatchObject({
        id: 'inv_offer',
        targetUserId: 'bob',
        requestedByUserId: 'alice',
        responseActionId: null,
      });
      expect(rows).toContainEqual({
        aggregateId,
        resource: { ...source, modelName: 'teamInvitation', version: 1 },
      });
    }

    const denied = yield* Effect.exit(
      push({
        ...responses,
        id: 'cmd_wrong_account',
        sessionIndex: 1,
        pushIndex: 1,
        claims: { identity: { userId: 'sam' }, claims: {} },
        nodeId: 'node_sam',
        sessionId: 'sesn_sam',
        payload: { ...decision, teamId: 'blue', userId: 'sam' },
      }),
    );
    expect(Exit.findErrorOption(denied)).toMatchObject({
      value: { code: 'invitation-unavailable' },
    });
    expect(yield* systemApi.executeServiceQuery(actions)).toEqual([]);

    yield* push({
      ...responses,
      id: 'cmd_join_blue',
      sessionIndex: 1,
      pushIndex: 1,
      payload: { ...decision, teamId: 'blue' },
    });
    yield* flush();
    expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
    expect(
      yield* systemApi.executeAggregateQuery({
        ...members,
        aggregateId: 'blue',
      }),
    ).toMatchObject([{ userId: 'bob' }]);
    const admins = {
      ...team,
      aggregateId: 'blue',
      query: teamDb.findMany(teamV2.models.teamAdmin, {
        where: { userId: { eq: 'bob' } },
      }),
    };
    expect(yield* systemApi.executeAggregateQuery(admins)).toHaveLength(1);
    const updated = yield* systemApi.executeServiceQuery(offers);
    expect(updated).toContainEqual(rows.find(row => row.aggregateId === 'red'));
    expect(
      updated.find(row => row.aggregateId === 'blue')?.resource,
    ).toMatchObject({
      id: 'inv_offer',
      responseActionId: decision.actionId,
      respondedByUserId: 'bob',
      status: 'accepted',
    });

    yield* push({
      ...responses,
      id: 'cmd_decline_red',
      sessionIndex: 2,
      pushIndex: 2,
      payload: { ...accept, actionId: 'iva_decline_red', action: 'decline' },
    });
    yield* flush();
    const answered = yield* systemApi.executeServiceQuery(offers);
    expect(
      answered.find(row => row.aggregateId === 'red')?.resource,
    ).toMatchObject({
      id: 'inv_offer',
      responseActionId: 'iva_decline_red',
      status: 'declined',
    });
    expect(answered).toContainEqual(
      updated.find(row => row.aggregateId === 'blue'),
    );
  }),
);

it.effect(
  'an older email observation cannot take the address back from another account',
  () =>
    Effect.gen(function* () {
      const { push, flush, systemApi, emails } = yield* setup;
      emails.push('bob@example.org');
      yield* TestClock.setTime(200);
      yield* push(refresh);
      yield* flush();
      // Deliver another account's observation with an earlier timestamp.
      yield* TestClock.setTime(100);
      yield* push({
        ...refresh,
        id: 'cmd_previous',
        claims: { identity: { userId: 'sam' }, claims: {} },
        nodeId: 'node_sam',
        sessionId: 'sesn_sam',
        payload: { userId: 'sam' },
      });
      yield* flush();
      expect(yield* systemApi.executeServiceQuery(addresses)).toMatchObject([
        { email: 'bob@example.org', userId: 'bob', observedAt: 200 },
      ]);
    }),
);

it.effect(
  'a replayed acceptance cannot restore membership or admin rights after removal',
  () =>
    Effect.gen(function* () {
      const { push, flush, systemApi } = yield* setup;
      yield* push({ ...direct, payload: { ...direct.payload, role: 'admin' } });
      yield* flush();
      yield* push({
        ...responses,
        id: 'cmd_join',
        sessionIndex: 1,
        pushIndex: 1,
        payload: accept,
      });
      yield* flush();
      expect(yield* systemApi.executeAggregateQuery(members)).toHaveLength(1);
      yield* push({
        ...provision,
        contractVersion: 2,
        id: 'cmd_remove',
        commandName: 'removeTeamMember',
        payload: { userId: 'bob' },
      });
      yield* push({
        ...provision,
        id: 'cmd_redelivery',
        commandName: 'applyInvitationAction',
        payload: {
          ...decision,
          verifiedEmail: null,
          observedAt: 0,
        },
      });
      yield* flush();
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
      expect(
        yield* systemApi.executeAggregateQuery({
          ...team,
          query: teamDb.findMany(teamV2.models.teamAdmin, {
            where: { userId: { eq: 'bob' } },
          }),
        }),
      ).toEqual([]);
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        { resource: { status: 'accepted', respondedByUserId: 'bob' } },
      ]);
    }),
);

it.effect('refuses a second recipient for an existing invitation ID', () =>
  Effect.gen(function* () {
    const { push, flush, systemApi } = yield* setup;
    yield* push(direct);
    const conflict = yield* Effect.exit(
      push({
        ...direct,
        id: 'cmd_replace',
        sessionIndex: 2,
        pushIndex: 2,
        payload: { ...direct.payload, targetUserId: 'another-user' },
      }),
    );
    expect(Exit.findErrorOption(conflict)).toMatchObject({
      value: { code: 'invitation-id-conflict' },
    });
    yield* flush();
    expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
      { resource: { targetUserId: 'bob', status: 'pending' } },
    ]);
  }),
);
