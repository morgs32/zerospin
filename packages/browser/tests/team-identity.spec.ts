import { describe, expect, it } from '@effect/vitest';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { makeServiceNodeDefinition } from '@zerospin/browser/ServiceNode/makeServiceNodeDefinition';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { validateAggregateSessionPayload } from '@zerospin/core/aggregateSession/prepareAggregateSessionCommand';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import * as Effect from 'effect/Effect';

import { moderatorTeamSession } from '../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';

import { inboxSession } from './local-identity/inboxSession.ts';

const { systemName, aggregateName, aggregateVersion, sessionName } =
  moderatorTeamSession;
const request = {
  apiUrl: 'https://team.invalid',
  publishableKey: 'pub_host',
  localAccountId: 'account_1',
  systemName,
  aggregateName,
  aggregateVersion,
  sessionName,
  lock: makeAggregateSessionLock(moderatorTeamSession),
};
const aggregateId = 'red';
const grant = {
  contractVersion: 2,
  identityBindings: { senderUserId: 'userId' },
};
const claims = {
  aggregateId,
  identity: { userId: 'user_bob', organizationId: 'org_acme' },
  projection: {},
  identityBindings: { sendMessage: grant },
};

describe('retained Team Session identity', () => {
  it.each([
    ['unverified account alias', { userId: 'user_alice' }],
    ['private policy claims', { claims: { role: 'moderator' } }],
    ['missing bindings', { identityBindings: undefined }],
    ['missing grant', { identityBindings: {} }],
    [
      'retired version',
      { identityBindings: { sendMessage: { ...grant, contractVersion: 1 } } },
    ],
    [
      'missing field',
      { identityBindings: { sendMessage: { ...grant, identityBindings: {} } } },
    ],
    [
      'extra field',
      {
        identityBindings: {
          sendMessage: {
            ...grant,
            identityBindings: { ...grant.identityBindings, body: 'userId' },
          },
        },
      },
    ],
    [
      'extra grant',
      { identityBindings: { sendMessage: grant, addMember: grant } },
    ],
    [
      'claim used as identity',
      {
        identityBindings: {
          sendMessage: { ...grant, identityBindings: { senderUserId: 'role' } },
        },
      },
    ],
    [
      'a different declared field for the protected sender',
      {
        identityBindings: {
          sendMessage: {
            ...grant,
            identityBindings: { senderUserId: 'organizationId' },
          },
        },
      },
    ],
    ['stale row selection', { projection: { role: 'editor' } }],
  ] as const)('rejects %s at discovery', async (_, replacement) => {
    await expect(
      makeAggregateNodeDefinition(
        request,
        { ...claims, ...replacement },
        aggregateId,
      ),
    ).rejects.toMatchObject({ code: 'session-identity-binding-invalid' });
  });

  it('partitions a read-only Aggregate by local account and every verified field', async () => {
    const lock = { ...request.lock, contracts: {}, identityBindings: {} };
    const verified = { ...claims, identityBindings: {} };
    const key = async (
      localAccountId: string,
      identity: typeof claims.identity,
    ) =>
      sessionKey(
        (
          await makeAggregateNodeDefinition(
            { ...request, localAccountId, lock },
            { ...verified, identity },
            aggregateId,
          )
        ).identity,
      );
    const initial = await key('local', claims.identity);
    expect(await key('other', claims.identity)).not.toBe(initial);
    expect(
      await key('local', { ...claims.identity, organizationId: 'other' }),
    ).not.toBe(initial);
  });

  it('keeps the same producer when the deadline changes', async () => {
    const key = async (facts: Readonly<Record<string, unknown>>) =>
      sessionKey(
        (await makeAggregateNodeDefinition(request, facts, aggregateId))
          .identity,
      );
    const initial = await key(claims);
    expect(await key({ ...claims, expiresAt: 1 })).toBe(initial);
  });

  it('uses the verified source key to populate the sender', async () => {
    const full = await Effect.runPromise(
      validateAggregateSessionPayload({
        contract: moderatorTeamSession.contracts.sendMessage,
        payload: { messageId: 'msg_direct', body: 'Hi!', attachments: [] },
        encodedClaims: {
          ...claims,
          identity: { chatUserId: 'user_bob' },
          identityBindings: {
            sendMessage: {
              ...grant,
              identityBindings: { senderUserId: 'chatUserId' },
            },
          },
        },
      }),
    );
    expect(full).toMatchObject({ senderUserId: 'user_bob' });
  });
});

describe('retained Service Session identity', () => {
  const service = {
    apiUrl: request.apiUrl,
    publishableKey: request.publishableKey,
    localAccountId: 'account_1',
    systemName: inboxSession.systemName,
    serviceName: inboxSession.serviceName,
    serviceVersion: inboxSession.serviceVersion,
    sessionName: inboxSession.sessionName,
    lock: makeServiceSessionLock(inboxSession),
  };
  const verified = {
    identity: { handle: 'alice', organizationId: 'org' },
    identityBindings: {
      sendMessage: { ...grant, identityBindings: { senderUserId: 'handle' } },
    },
  };

  it.each([
    ['credentials', { credentials: 'private' }],
    ['policy response', { access: { role: 'editor' } }],
    ['policy claims', { claims: {} }],
    ['incomplete identity', { identity: { handle: 'alice' } }],
    ['different grant', { identityBindings: claims.identityBindings }],
  ] as const)('refuses %s before offline discovery', async (_, replacement) => {
    await expect(
      makeServiceNodeDefinition(service, { ...verified, ...replacement }),
    ).rejects.toMatchObject({ code: 'session-identity-binding-invalid' });
  });
});
