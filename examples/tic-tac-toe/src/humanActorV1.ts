import { RoutePattern } from '@remix-run/route-pattern';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeActorIdentity } from '@zerospin/core/identity/make/makeActorIdentity/makeActorIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { createGame } from './contracts/createGameV1';
import { playX } from './contracts/playXV1';
import { claimsSchema, credentialsSchema, game } from './gameV1';
import { authenticateGameGuest } from './guestClaims';

const db = makeQueryDbVersion({ models: { game } });
const path = RoutePattern.parse('/:aggregateId/:instanceId');
const identity = makeActorIdentity({ claims: claimsSchema, actorPath: path });
export const human = makeAggregateActorRelease(
  { name: 'human' },
  {
    authentication: {
      credentialsSchema,
      authenticate: ({ aggregateId, credentials }) =>
        Effect.tryPromise({
          try: async () => {
            const { env } = await import('cloudflare:workers');
            return authenticateGameGuest(
              credentials.token,
              JSON.parse(env.EXAMPLE_VERIFICATION_JWK),
              aggregateId,
            );
          },
          catch: () => makeZerospinError('game-guest-unauthorized'),
        }),
    },
    version: 1,
    db,
    exposedModels: db.models,
    identity,
    selections: {
      game: db.query.game.findMany({
        where: { id: { eq: identity.sql.placeholder('instanceId') } },
      }),
    },
    contracts: { createGame, playX },
  },
);
