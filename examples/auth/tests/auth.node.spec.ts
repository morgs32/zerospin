import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { account } from '#auth/accountV1.ts';
import { authDatabase } from '#auth/authDatabase.ts';
import { authV1 } from '#auth/authV1.ts';
import { session } from '#auth/sessionV1.ts';
import { user } from '#auth/userV1.ts';
import { describe, expect, it } from '@effect/vitest';
import * as sdk from '@zerospin/sdk';
import { makeSystem } from '@zerospin/sdk/server';
import {
  makeSystemHarness,
  type ISystemHarnessApplicationApi,
} from '@zerospin/sdk/testing';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { DateTime, Deferred, Effect, Layer } from 'effect';
import { vi } from 'vitest';

const system = makeSystem({
  name: 'auth',
  aggregates: {},
  services: { auth: { releases: { 1: authV1 } } },
});
const db = sdk.makeQueryDbVersion({ models: authV1.models });
const owner = { serviceName: authV1.name, serviceVersion: authV1.version };
const body = {
  name: 'Alex',
  email: 'Alex@example.test',
  password: randomBytes(24).toString('hex'),
};

const setup = Effect.fn('auth.setup')(function* (
  databaseHooks: BetterAuthOptions['databaseHooks'] = {},
) {
  const ready = yield* Deferred.make<ISystemHarnessApplicationApi>();
  const harness = yield* makeSystemHarness({
    system,
    layer: api => Layer.effectDiscard(Deferred.succeed(ready, api)),
  });
  const api = yield* Deferred.await(ready);
  const links: string[] = [];
  const auth = betterAuth({
    baseURL: 'https://auth.example.test',
    secret: randomBytes(32).toString('hex'),
    database: authDatabase(api),
    databaseHooks,
    logger: { disabled: true },
    telemetry: { enabled: false },
    advanced: {
      database: {
        generateId: ({ model }) => {
          if (model === 'user') return sdk.prefixId(user, randomUUID());
          if (model === 'account') return sdk.prefixId(account, randomUUID());
          if (model === 'session') return sdk.prefixId(session, randomUUID());
          throw new Error('Unsupported model');
        },
      },
    },
    emailAndPassword: { enabled: true, requireEmailVerification: true },
    emailVerification: {
      sendVerificationEmail: async ({ url }) => {
        links.push(url);
      },
    },
    session: { disableSessionRefresh: true, cookieCache: { enabled: false } },
  });
  const rows = harness.flush().pipe(
    Effect.andThen(
      Effect.all({
        users: api.executeServiceQuery({
          ...owner,
          query: db.findMany(db.models.user),
        }),
        accounts: api.executeServiceQuery({
          ...owner,
          query: db.findMany(db.models.account),
        }),
        sessions: api.executeServiceQuery({
          ...owner,
          query: db.findMany(db.models.session),
        }),
      }),
    ),
  );
  return { auth, links, rows, api };
});

describe('Better Auth on the Auth Service', () => {
  it.effect(
    'registers one unverified user and linked credential without a session',
    () =>
      Effect.gen(function* () {
        const { auth, rows, links } = yield* setup();
        const result = yield* Effect.promise(() =>
          auth.api.signUpEmail({ body }),
        );
        expect(result.token === null).toBe(true);
        expect(result.user).toMatchObject({
          name: body.name,
          email: 'alex@example.test',
          emailVerified: false,
        });
        const { users, accounts, sessions } = yield* rows;
        expect(users).toMatchObject([
          {
            id: result.user.id,
            email: 'alex@example.test',
            emailVerified: false,
          },
        ]);
        expect(accounts).toMatchObject([
          { userId: result.user.id, sealedPassword: expect.any(String) },
        ]);
        const sealed = accounts[0]!.sealedPassword;
        expect(
          /^[0-9a-f]+$/.test(sealed) && !sealed.includes(body.password),
        ).toBe(true);
        expect(sessions).toEqual([]);
        expect(links.length).toBe(1);
        expect(new URL(links[0]!).pathname).toBe('/api/auth/verify-email');
      }),
  );

  /*
   * 1. Pause both calls after the email lookup and provisional user insert.
   * 2. Let both commands compete for the same address.
   */
  it.effect(
    'keeps duplicate responses private when both initial reads miss',
    () =>
      Effect.gen(function* () {
        // 1 — Both provisional users must still be private to their callbacks.
        let arrivals = 0;
        let afterCreates = 0;
        const bothReady = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const { auth, rows, links } = yield* setup({
          account: {
            create: {
              before: async () => {
                if (++arrivals === 2) bothReady.resolve();
                await resume.promise;
              },
              after: async () => {
                afterCreates++;
              },
            },
          },
        });
        const attempts = Promise.all([
          auth.api.signUpEmail({ body }),
          auth.api.signUpEmail({
            body: { ...body, email: 'ALEX@example.test', name: 'Blair' },
          }),
        ]);
        yield* Effect.promise(() => bothReady.promise);
        expect(yield* rows).toEqual({ users: [], accounts: [], sessions: [] });
        expect(links.length).toBe(0);

        // 2 — Only the winner's after-commit hooks may run.
        resume.resolve();
        const results = yield* Effect.promise(() => attempts);
        const { users, accounts } = yield* rows;
        expect(users.length).toBe(1);
        expect(accounts).toMatchObject([{ userId: users[0]!.id }]);
        expect(arrivals).toBe(2);
        expect(afterCreates).toBe(1);
        expect(links.length).toBe(1);
        expect(results.map(r => r.user.name)).toEqual(['Alex', 'Blair']);
        expect(results.filter(r => r.user.id === users[0]!.id).length).toBe(1);
        yield* Effect.promise(() => auth.handler(new Request(links[0]!)));
        expect((yield* rows).users[0]?.emailVerified).toBe(true);
        for (const result of results) {
          expect(result.token === null).toBe(true);
          expect(result.user).toEqual({
            name: expect.any(String),
            email: 'alex@example.test',
            emailVerified: false,
            image: null,
            id: expect.stringMatching(/^usr_/),
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
          });
        }
      }),
  );

  it.effect(
    'rolls back the user when the credential insert collides, with no second email',
    () =>
      Effect.gen(function* () {
        const { auth, rows, links } = yield* setup({
          account: {
            create: { before: async () => ({ data: { id: 'acc_collision' } }) },
          },
        });
        yield* Effect.promise(() => auth.api.signUpEmail({ body }));
        const before = yield* rows;
        expect(before.accounts).toMatchObject([{ id: 'acc_collision' }]);
        yield* Effect.promise(() =>
          expect(
            auth.api.signUpEmail({
              body: { ...body, email: 'other@example.test' },
            }),
          ).rejects.toThrow('operation-unique-conflict'),
        );
        expect(yield* rows).toEqual(before);
        expect(links.length).toBe(1);
      }),
  );

  it.effect('leaves both rows absent when a hook declines the credential', () =>
    Effect.gen(function* () {
      const { auth, links, rows } = yield* setup({
        account: { create: { before: async () => false } },
      });
      yield* Effect.promise(() =>
        expect(auth.api.signUpEmail({ body })).rejects.toThrow(
          'Incomplete registration',
        ),
      );
      expect(yield* rows).toEqual({ users: [], accounts: [], sessions: [] });
      expect(links.length).toBe(0);
    }),
  );

  it.effect(
    'does not retry registration or release email on an unknown command outcome',
    () =>
      Effect.gen(function* () {
        const { auth, api, links } = yield* setup();
        const registerUser = vi.fn(() =>
          Effect.fail(sdk.makeZerospinError('reply-unavailable')),
        );
        vi.spyOn(api, 'getServiceApi').mockReturnValue({
          actors: { system: () => ({ registerUser }) },
        });
        const disconnected = betterAuth({
          ...auth.options,
          database: authDatabase(api),
        });
        yield* Effect.promise(() =>
          expect(disconnected.api.signUpEmail({ body })).rejects.toMatchObject({
            code: 'reply-unavailable',
          }),
        );
        expect(registerUser).toHaveBeenCalledTimes(1);
        expect(links.length).toBe(0);
      }),
  );

  it.effect.each([
    { field: 'userId', data: { userId: 'usr_other' } },
    { field: 'accountId', data: { accountId: 'usr_other' } },
  ])('rejects a credential with a different $field', ({ data }) =>
    Effect.gen(function* () {
      const { auth, links, rows } = yield* setup({
        account: { create: { before: async () => ({ data }) } },
      });
      yield* Effect.promise(() =>
        expect(auth.api.signUpEmail({ body })).rejects.toThrow(
          'Credential owner mismatch',
        ),
      );
      expect(yield* rows).toEqual({ users: [], accounts: [], sessions: [] });
      expect(links.length).toBe(0);
    }),
  );

  it.effect('rejects verification for a different email at commit', () =>
    Effect.gen(function* () {
      const { api, auth, rows } = yield* setup();
      yield* Effect.promise(() => auth.api.signUpEmail({ body }));
      const userId = (yield* rows).users[0]!.id;
      const wrongAddress = yield* api
        .getServiceApi(authV1)
        .actors.system()
        .verifyEmail({
          userId,
          email: 'other@example.test',
        });
      expect(wrongAddress).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'verification-user-mismatch' },
      });
      expect((yield* rows).users[0]?.emailVerified).toBe(false);
    }),
  );

  it.effect(
    'requires verification and the matching credential at session creation',
    () =>
      Effect.gen(function* () {
        const { api, auth, rows, links } = yield* setup();
        const actor = api.getServiceApi(authV1).actors.system();
        yield* Effect.promise(() => auth.api.signUpEmail({ body }));
        const { users, accounts } = yield* rows;
        const userId = users[0]!.id;
        const sessionData = {
          userId,
          sessionId: sdk.prefixId(session, 'refused'),
          expiresAt: yield* DateTime.nowAsDate,
          tokenDigest: '0'.repeat(64),
        };
        const unverified = yield* actor.createSession({
          ...sessionData,
          accountId: accounts[0]!.id,
        });
        expect(unverified).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'session-credential-mismatch' },
        });
        yield* Effect.promise(() => auth.handler(new Request(links[0]!)));
        expect((yield* rows).users[0]?.emailVerified).toBe(true);
        yield* Effect.promise(() =>
          auth.api.signUpEmail({
            body: { ...body, email: 'other@example.test' },
          }),
        );
        const other = (yield* rows).accounts.find(
          row => row.userId !== userId,
        )!;
        const mismatch = yield* actor.createSession({
          ...sessionData,
          accountId: other.id,
        });
        expect(mismatch).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'session-credential-mismatch' },
        });
        expect((yield* rows).sessions).toEqual([]);
      }),
  );

  /*
   * 1. Verify the address using the captured HTTP link.
   * 2. Check the issued cookie against the stored digest.
   * 3. Revoke the second session and sign out of the first.
   */
  it.effect(
    'follows the verification link, issues signed cookies and revokes only the selected session',
    () =>
      Effect.gen(function* () {
        const { auth, links, rows } = yield* setup();

        // 1 — Require verification and a valid password.
        const registered = yield* Effect.promise(() =>
          auth.api.signUpEmail({ body }),
        );
        const credentials = { email: body.email, password: body.password };
        const refused = yield* Effect.promise(() =>
          auth.api.signInEmail({ body: credentials, asResponse: true }),
        );
        expect(refused.status).toBe(403);
        expect(yield* Effect.promise(() => refused.json())).toMatchObject({
          code: 'EMAIL_NOT_VERIFIED',
        });
        const invalid = yield* Effect.promise(() =>
          auth.api.verifyEmail({
            query: { token: 'invalid' },
            asResponse: true,
          }),
        );
        expect(invalid.status).toBe(401);
        expect((yield* rows).users[0]?.emailVerified).toBe(false);
        const verified = yield* Effect.promise(() =>
          auth.handler(new Request(links[0]!)),
        );
        expect(verified.status).toBe(302);
        expect(verified.headers.get('location')).toBe('/');
        expect((yield* rows).users[0]?.emailVerified).toBe(true);
        const wrong = yield* Effect.promise(() =>
          auth.api.signInEmail({
            body: { ...credentials, password: 'wrong-password' },
            asResponse: true,
          }),
        );
        expect(wrong.status).toBe(401);
        expect(yield* Effect.promise(() => wrong.json())).toMatchObject({
          code: 'INVALID_EMAIL_OR_PASSWORD',
        });
        expect((yield* rows).sessions).toEqual([]);

        // 2 — Reuse the signed cookie without a session cache.
        const first = yield* Effect.promise(() =>
          auth.api.signInEmail({ body: credentials, returnHeaders: true }),
        );
        const headers = new Headers({
          cookie: first.headers.get('set-cookie')!.split(';')[0]!,
        });
        const current = yield* Effect.promise(() =>
          auth.api.getSession({ headers }),
        );
        expect(current?.user.id).toBe(registered.user.id);
        const digest = createHash('sha256')
          .update(first.response.token)
          .digest('hex');
        expect((yield* rows).sessions).toMatchObject([
          {
            userId: registered.user.id,
            tokenDigest: digest,
            id: current?.session.id,
          },
        ]);

        // 3 — Replay both original cookies after their respective deletions.
        const second = yield* Effect.promise(() =>
          auth.api.signInEmail({ body: credentials, returnHeaders: true }),
        );
        const secondHeaders = new Headers({
          cookie: second.headers.get('set-cookie')!.split(';')[0]!,
        });
        expect((yield* rows).sessions.length).toBe(2);
        const revoked = yield* Effect.promise(() =>
          auth.api.revokeSession({
            headers,
            body: { token: second.response.token },
          }),
        );
        expect(revoked.status).toBe(true);
        expect((yield* rows).sessions).toMatchObject([{ tokenDigest: digest }]);
        expect(
          (yield* Effect.promise(() =>
            auth.api.getSession({ headers: secondHeaders }),
          )) === null,
        ).toBe(true);
        const signedOut = yield* Effect.promise(() =>
          auth.api.signOut({ headers, returnHeaders: true }),
        );
        expect(signedOut.response.success).toBe(true);
        expect(signedOut.headers.get('set-cookie')?.includes('Max-Age=0')).toBe(
          true,
        );
        expect((yield* rows).sessions).toEqual([]);
        expect(
          (yield* Effect.promise(() => auth.api.getSession({ headers }))) ===
            null,
        ).toBe(true);
      }),
  );

  it.effect(
    'distinguishes cookie clearing from revocation when deletion fails',
    () =>
      Effect.gen(function* () {
        const { auth, links, rows } = yield* setup();
        yield* Effect.promise(() => auth.api.signUpEmail({ body }));
        yield* Effect.promise(() => auth.handler(new Request(links[0]!)));
        const signedIn = yield* Effect.promise(() =>
          auth.api.signInEmail({
            body: { email: body.email, password: body.password },
            returnHeaders: true,
          }),
        );
        const headers = new Headers({
          cookie: signedIn.headers.get('set-cookie')!.split(';')[0]!,
        });
        const { adapter } = yield* Effect.promise(() => auth.$context);
        vi.spyOn(adapter, 'delete').mockRejectedValueOnce(
          new Error('Deletion unavailable'),
        );
        const signedOut = yield* Effect.promise(() =>
          auth.api.signOut({ headers, returnHeaders: true }),
        );
        expect(signedOut.response.success).toBe(true);
        expect(signedOut.headers.get('set-cookie')?.includes('Max-Age=0')).toBe(
          true,
        );
        expect((yield* rows).sessions.length).toBe(1);
        const replay = yield* Effect.promise(() =>
          auth.api.getSession({ headers }),
        );
        expect(replay?.user.id).toBe(signedIn.response.user.id);
      }),
  );
});
