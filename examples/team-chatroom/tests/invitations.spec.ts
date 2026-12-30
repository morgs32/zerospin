import { expect, it } from '@effect/vitest';
import { makeZerospinError } from '@zerospin/error';
import * as sdk from '@zerospin/sdk';
import {
  executeAggregateSessionCommand,
  makeSystemHarness,
} from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as TestClock from 'effect/testing/TestClock';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the example’s own releases and substitute its Clerk provider. */
import { inviteeSession } from '../src/zerospin/inviteeSession.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
import { VerifiedEmailProvider } from '../src/zerospin/verifiedEmailProvider.ts';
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
const teamDb = sdk.makeQueryDbVersion(teamV2);
const usersDb = sdk.makeQueryDbVersion(usersV1);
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
  query: usersDb.findMany(teamInvitationV1),
};
const direct = {
  ...invite,
  payload: { ...offer, targetEmail: null, targetUserId: 'bob' },
} as const;
const response = { invitationId: offer.invitationId };
const bobInvitee = {
  definition: inviteeSession,
  aggregateId: team.aggregateId,
  claims: {
    aggregateId: team.aggregateId,
    identity: { userId: 'bob' },
    claims: {},
    projection: {},
    identityBindings: teamV2.actors.invitee.identityBindings,
  },
};

const setup = Effect.gen(function* () {
  const emails: string[] = [];
  const provider: typeof VerifiedEmailProvider.Service = {
    read: () => Effect.succeed([...emails]),
  };
  const harness = yield* makeSystemHarness({
    system,
    layer: () => Layer.succeed(VerifiedEmailProvider, provider),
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
  return { ...harness, emails, provider };
});

it('keeps the email observation private to the verified email request', () => {
  expect(usersV1.contracts).not.toHaveProperty('applyVerifiedEmails');
});

it.effect('commits a direct acceptance before Users sees the decision', () =>
  Effect.gen(function* () {
    const { push, flush, openAggregateSession, systemApi } = yield* setup;
    yield* push(direct);
    yield* flush();
    const session = yield* openAggregateSession(bobInvitee);
    const outcome = yield* executeAggregateSessionCommand({
      session,
      contractName: 'acceptInvitation',
      payload: response,
    });
    expect(outcome._tag).toBe('Success');
    expect(yield* systemApi.executeAggregateQuery(members)).toMatchObject([
      { userId: 'bob' },
    ]);
    expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
      { resource: { status: 'pending' } },
    ]);
    yield* flush();
    expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
      { resource: { status: 'accepted', respondedByUserId: 'bob' } },
    ]);
  }),
);

it.effect.each(['acceptInvitation', 'declineInvitation'] as const)(
  '%s rechecks the verified email after the inbox and Team Session opened',
  contractName =>
    Effect.gen(function* () {
      const { push, flush, openAggregateSession, systemApi, emails } =
        yield* setup;
      yield* push(invite);
      yield* flush();
      expect(yield* systemApi.executeServiceQuery(addresses)).toEqual([]);
      emails.push('BOB@example.org');
      yield* push(refresh);
      yield* flush();
      const session = yield* openAggregateSession(bobInvitee);
      emails.length = 0;
      const denied = yield* executeAggregateSessionCommand({
        session,
        contractName,
        payload: response,
      });
      expect(denied).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'invitation-unavailable' },
      });
      yield* flush();
      expect(yield* systemApi.executeServiceQuery(addresses)).toMatchObject([
        { email: 'bob@example.org', userId: 'bob' },
      ]);
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        { resource: { status: 'pending', respondedByUserId: null } },
      ]);
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);

      emails.push('BOB@example.org');
      const outcome = yield* executeAggregateSessionCommand({
        session,
        contractName,
        payload: response,
      });
      expect(outcome._tag).toBe('Success');
      yield* flush();
      const accepted = contractName === 'acceptInvitation';
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        {
          resource: {
            status: accepted ? 'accepted' : 'declined',
            respondedByUserId: 'bob',
          },
        },
      ]);
      expect(yield* systemApi.executeAggregateQuery(members)).toHaveLength(
        accepted ? 1 : 0,
      );
    }),
);

it.effect('checks the exact email offer even when another one matches', () =>
  Effect.gen(function* () {
    const { push, flush, openAggregateSession, systemApi, emails } =
      yield* setup;
    yield* push(invite);
    yield* push({
      ...invite,
      id: 'cmd_other',
      sessionIndex: 2,
      pushIndex: 2,
      payload: {
        ...offer,
        invitationId: 'inv_other',
        targetEmail: 'sam@example.org',
      },
    });
    emails.push('bob@example.org');
    const session = yield* openAggregateSession(bobInvitee);
    const outcome = yield* executeAggregateSessionCommand({
      session,
      contractName: 'acceptInvitation',
      payload: { invitationId: 'inv_other' },
    });
    expect(outcome).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'invitation-unavailable' },
    });
    yield* flush();
    const rows = yield* systemApi.executeServiceQuery(offers);
    expect(
      rows.find(row => row.resource.id === 'inv_other')?.resource,
    ).toMatchObject({
      status: 'pending',
      respondedByUserId: null,
    });
    expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
  }),
);

it.effect(
  'keeps user ID invitations usable during a Clerk email lookup outage',
  () =>
    Effect.gen(function* () {
      const { push, openAggregateSession, systemApi, provider } = yield* setup;
      yield* push(invite);
      yield* push({
        ...direct,
        id: 'cmd_direct',
        sessionIndex: 2,
        pushIndex: 2,
        payload: { ...direct.payload, invitationId: 'inv_direct' },
      });
      provider.read = () =>
        Effect.fail(makeZerospinError('verified-emails-unavailable'));
      const session = yield* openAggregateSession(bobInvitee);
      const unavailable = yield* executeAggregateSessionCommand({
        session,
        contractName: 'acceptInvitation',
        payload: response,
      });
      expect(unavailable).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'verified-emails-unavailable' },
      });
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
      const directOutcome = yield* executeAggregateSessionCommand({
        session,
        contractName: 'acceptInvitation',
        payload: { invitationId: 'inv_direct' },
      });
      expect(directOutcome._tag).toBe('Success');
      expect(yield* systemApi.executeAggregateQuery(members)).toHaveLength(1);
      provider.read = () => Effect.succeed(['bob@example.org']);
      const retry = yield* executeAggregateSessionCommand({
        session,
        contractName: 'declineInvitation',
        payload: response,
      });
      expect(retry._tag).toBe('Success');
    }),
);

it.effect.each(['revoked', 'expired', 'another recipient'] as const)(
  'refuses a stale or misdirected acceptance (%s)',
  reason =>
    Effect.gen(function* () {
      const { push, flush, openAggregateSession, systemApi } = yield* setup;
      yield* push(
        reason === 'another recipient'
          ? {
              ...direct,
              payload: { ...direct.payload, targetUserId: 'sam' },
            }
          : direct,
      );
      yield* flush();
      const session = yield* openAggregateSession(bobInvitee);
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
      } else if (reason === 'expired') {
        yield* TestClock.adjust('7 days');
      }
      const outcome = yield* executeAggregateSessionCommand({
        session,
        contractName: 'acceptInvitation',
        payload: response,
      });
      expect(outcome).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'invitation-unavailable' },
      });
      yield* flush();
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        {
          resource: {
            status: reason === 'revoked' ? 'revoked' : 'pending',
            respondedByUserId: null,
          },
        },
      ]);
    }),
);

it.effect(
  'a second acceptance cannot restore membership or admin rights after removal',
  () =>
    Effect.gen(function* () {
      const { push, flush, openAggregateSession, systemApi } = yield* setup;
      const admins = {
        ...team,
        query: teamDb.findMany(teamV2.models.teamAdmin, {
          where: { userId: { eq: 'bob' } },
        }),
      };
      yield* push({ ...direct, payload: { ...direct.payload, role: 'admin' } });
      const session = yield* openAggregateSession(bobInvitee);
      const joined = yield* executeAggregateSessionCommand({
        session,
        contractName: 'acceptInvitation',
        payload: response,
      });
      expect(joined._tag).toBe('Success');
      expect(yield* systemApi.executeAggregateQuery(members)).toHaveLength(1);
      expect(yield* systemApi.executeAggregateQuery(admins)).toHaveLength(1);
      yield* push({
        ...provision,
        contractVersion: 2,
        id: 'cmd_remove',
        commandName: 'removeTeamMember',
        payload: { userId: 'bob' },
      });
      const retried = yield* executeAggregateSessionCommand({
        session,
        contractName: 'acceptInvitation',
        payload: response,
      });
      expect(retried).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'invitation-unavailable' },
      });
      yield* flush();
      expect(yield* systemApi.executeAggregateQuery(members)).toEqual([]);
      expect(yield* systemApi.executeAggregateQuery(admins)).toEqual([]);
      expect(yield* systemApi.executeServiceQuery(offers)).toMatchObject([
        { resource: { status: 'accepted', respondedByUserId: 'bob' } },
      ]);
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
