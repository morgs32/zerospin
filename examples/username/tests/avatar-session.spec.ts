import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from '@effect/vitest';
import { executeAggregateSessionCommand } from '@zerospin/core/testing/systemHarness/harnessAggregateSession';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { TestClock } from 'effect/testing';
import { SignJWT } from 'jose';
import { afterEach, vi } from 'vitest';

import { avatarSession } from '../src/avatarSession.ts';
import { system } from '../src/system.ts';
import { userAggregateV2 } from '../src/userAggregateV2.ts';
import { avatarDemoAggregateId, userId } from '../src/userId.ts';
import { userV1 } from '../src/userV1.ts';

const { publicKey, privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
});
vi.mock('cloudflare:workers', () => ({
  env: {
    EXAMPLE_VERIFICATION_JWK: JSON.stringify(
      publicKey.export({ format: 'jwk' }),
    ),
  },
}));

const userRow = (aggregateId: string) => ({
  aggregateName: 'user',
  aggregateVersion: 2,
  aggregateId,
  query: userAggregateV2.actors.user.db.findFirst(userV1),
});

describe('Avatar Session', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.effect.each([
    { field: 'address', aggregateId: 'another', subject: userId },
    {
      field: 'subject',
      aggregateId: avatarDemoAggregateId,
      subject: 'another',
    },
  ])(
    'refuses a different $field before creating the user',
    ({ aggregateId, subject }) =>
      Effect.gen(function* () {
        const harness = yield* makeSystemHarness({ system });
        const exit = yield* Effect.exit(
          harness.openAggregateSession({
            definition: avatarSession,
            aggregateId,
            claims: {
              aggregateId,
              identity: { userId: subject },
              claims: {},
              identityBindings: {},
              projection: {},
            },
          }),
        );
        expect(Exit.findErrorOption(exit)).toMatchObject({
          value: { code: 'session-access-revoked' },
        });
        expect(
          yield* harness.systemApi.executeAggregateQuery(userRow(aggregateId)),
        ).toBeUndefined();
      }).pipe(Effect.provide(NanoIdFactory)),
  );

  it.effect('stops an open avatar Session at the verified token deadline', () =>
    Effect.gen(function* () {
      const issuedAt = Date.UTC(2026, 9, 27);
      vi.setSystemTime(issuedAt);
      const exp = issuedAt / 1000 + 600;
      const token = yield* Effect.promise(() =>
        new SignJWT({})
          .setProtectedHeader({ alg: 'ES256' })
          .setIssuer('username-storybook')
          .setAudience('avatar-story')
          .setSubject(userId)
          .setExpirationTime(exp)
          .sign(privateKey),
      );
      const aggregateId = avatarDemoAggregateId;
      const facts =
        yield* userAggregateV2.actors.user.authentication.authenticate({
          credentials: { token },
          aggregateId,
        });
      expect(facts.expiresAt).toBe(exp * 1000);
      yield* TestClock.setTime(exp * 1000 - 1);
      const harness = yield* makeSystemHarness({ system });
      const session = yield* harness.openAggregateSession({
        definition: avatarSession,
        aggregateId,
        claims: { ...facts, aggregateId, projection: {}, identityBindings: {} },
      });
      const row = harness.systemApi.executeAggregateQuery(userRow(aggregateId));
      expect(yield* row).toMatchObject({ id: userId, username: null });
      yield* TestClock.adjust('1 milli');
      const exit = yield* Effect.exit(
        executeAggregateSessionCommand({
          session,
          contractName: 'updateUsername',
          payload: { username: 'expired' },
        }),
      );
      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: { code: 'session-access-expired' },
      });
      expect(yield* row).toMatchObject({ id: userId, username: null });
    }).pipe(Effect.provide(NanoIdFactory)),
  );
});
