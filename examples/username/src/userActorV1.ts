import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { importJWK, jwtVerify } from 'jose';

import { updateUsernameV1 } from './updateUsernameV1';
import { avatarDemoAggregateId, userId } from './userId';
import { userIdentity } from './userIdentity';
import { userV1 } from './userV1';

const db = makeQueryDbVersion({ models: { user: userV1 } });

export const userActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'user' }),
  version: 1,
  db,
  authorize: ({ identity, aggregateId }) =>
    aggregateId === avatarDemoAggregateId && identity.userId === userId
      ? Effect.void
      : Effect.fail(new ActorAccessDenied()),
  session: {
    exposedModels: { user: userV1 },
    initialize: ({ db, executeCommand }) =>
      Effect.gen(function* () {
        const user = yield* db.findFirst(userV1, {
          where: { id: { eq: userId } },
        });
        if (user !== undefined) return;

        const outcome = yield* executeCommand({
          commandName: 'createUser',
          contractVersion: 1,
          payload: { id: userId },
        });
        if (
          outcome.result._tag === 'Failure' &&
          outcome.result.failure.code !== 'user-already-exists'
        ) {
          return yield* makeZerospinError({
            code: 'username-user-creation-failed',
            message: outcome.result.failure.message,
          });
        }
      }),
  },
  authentication: {
    identity: userIdentity,
    credentialsSchema: Schema.Struct({ token: Schema.String }),
    authenticate: Effect.fn('user.authenticate')(function* ({ credentials }) {
      const key = yield* Effect.tryPromise({
        try: async () => {
          const { env } = await import('cloudflare:workers');
          return importJWK(JSON.parse(env.EXAMPLE_VERIFICATION_JWK), 'ES256');
        },
        catch: () => makeZerospinError('avatar-verification-key-invalid'),
      });
      const { payload } = yield* Effect.tryPromise({
        try: () =>
          jwtVerify(credentials.token, key, {
            algorithms: ['ES256'],
            issuer: 'username-storybook',
            audience: 'avatar-story',
            subject: userId,
            requiredClaims: ['sub', 'exp'],
          }),
        catch: () => makeZerospinError('avatar-token-invalid'),
      });
      if (typeof payload.exp !== 'number') {
        return yield* makeZerospinError('avatar-token-invalid');
      }
      return {
        identity: { userId },
        claims: {},
        expiresAt: payload.exp * 1000,
      };
    }),
  },

  contracts: { updateUsername: updateUsernameV1 },
  selections: {
    user: db.findMany(userV1, { where: { id: { eq: userId } } }),
  },
});
