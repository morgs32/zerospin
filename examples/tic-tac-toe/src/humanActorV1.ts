import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { createGame } from './contracts/createGameV1';
import { playX } from './contracts/playXV1';
import { credentialsSchema, game, gameClaimsSchema } from './gameV1';
import { authenticateGameGuest } from './guestClaims';

const db = makeQueryDbVersion({ models: { game } });
// The verified Aggregate address is <guest UUID>.<game UUID>.
export const aggregateGameId = sql<string>`'gam_' || substr(${sql.placeholder('aggregateId')}, instr(${sql.placeholder('aggregateId')}, '.') + 1)`;

export const human = makeActor({
  definition: defineAggregateActor({ name: 'human' }),
  authentication: {
    credentialsSchema,
    claimsSchema: gameClaimsSchema,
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
  models: db.models,
  selections: {
    game: db.findMany(game, {
      where: { RAW: (row, { eq }) => eq(row.id, aggregateGameId) },
    }),
  },
  contracts: { createGame, playX },
});
