import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createGame } from './contracts/createGameV1';
import { playX } from './contracts/playXV1';
import { gameModel } from './gameModel';
import { game } from './gameV1';
import { authenticateGameGuest } from './guestClaims';
import { isValidMove } from './isValidMove';
import { playerIdentity } from './playerIdentity';

const db = makeQueryDbVersion({ models: { game } });
// The verified Aggregate address is <guest UUID>.<game UUID>.
export const aggregateGameId = sql<string>`'gam_' || substr(${sql.placeholder('aggregateId')}, instr(${sql.placeholder('aggregateId')}, '.') + 1)`;

export function gameIdFromAddress(aggregateId: string) {
  const [, gameId, extra] = aggregateId.split('.');
  return gameId && extra === undefined
    ? `${gameModel.abbreviation}_${gameId}`
    : undefined;
}

export const human = makeActor({
  definition: defineAggregateActor({ name: 'human' }),
  authentication: {
    identity: playerIdentity,
    credentialsSchema: Schema.Struct({ token: Schema.String }),
    authenticate: ({ aggregateId, credentials }) =>
      Effect.tryPromise({
        try: async () => {
          const { env } = await import('cloudflare:workers');
          const { userId, expiresAt } = await authenticateGameGuest(
            credentials.token,
            JSON.parse(env.EXAMPLE_VERIFICATION_JWK),
            aggregateId,
          );
          return {
            identity: { userId },
            expiresAt,
          };
        },
        catch: () => makeZerospinError('game-guest-unauthorized'),
      }),
  },
  version: 1,
  db,
  authorize: ({ aggregateId, identity }) =>
    aggregateId.split('.')[0] === identity.userId
      ? Effect.void
      : Effect.fail(new ActorAccessDenied()),
  exposedModels: db.models,
  session: {},
  selections: {
    game: db.findMany(game, {
      where: { RAW: (row, { eq }) => eq(row.id, aggregateGameId) },
    }),
  },
  guards: {
    createGame: ({ aggregateId, payload }) =>
      gameIdFromAddress(aggregateId) !== payload.id
        ? Effect.fail(makeZerospinError('invalid-move'))
        : Effect.void,
    playX: ({ aggregateId, db, payload }) =>
      Effect.gen(function* () {
        if (gameIdFromAddress(aggregateId) !== payload.id) {
          return yield* makeZerospinError('invalid-move');
        }
        const current = yield* db.findFirst(game, {
          where: { id: { eq: payload.id } },
        });
        if (!isValidMove(current?.board, payload, 'X')) {
          return yield* makeZerospinError('invalid-move');
        }
      }),
  },
  contracts: { createGame, playX },
});
