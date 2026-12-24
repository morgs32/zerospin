import { describe, expect, it } from '@effect/vitest';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { validateAggregateSessionPayload } from '@zerospin/core/aggregateSession/prepareAggregateSessionCommand';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import * as Effect from 'effect/Effect';

import { moderatorTeamSession } from '../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';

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
  claims: { role: 'moderator' },
  projection: {},
  identityBindings: { sendMessage: grant },
};

describe('retained Team Session identity', () => {
  it.each([
    ['unverified account alias', { userId: 'user_alice' }],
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

  it('keeps an exact grant in the producer key while refreshable access facts can change', async () => {
    const key = async (facts: Readonly<Record<string, unknown>>) =>
      sessionKey(
        (await makeAggregateNodeDefinition(request, facts, aggregateId))
          .identity,
      );
    const initial = await key(claims);
    expect(
      await key({ ...claims, claims: { role: 'editor' }, expiresAt: 1 }),
    ).toBe(initial);
    expect(
      await key({
        ...claims,
        identityBindings: {
          sendMessage: {
            ...grant,
            identityBindings: { senderUserId: 'organizationId' },
          },
        },
      }),
    ).not.toBe(initial);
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
