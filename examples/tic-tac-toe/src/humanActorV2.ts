import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { savePositionV1 } from './contracts/savePositionV1';
import { game } from './gameV1';
import { aggregateGameId, gameIdFromAddress, human } from './humanActorV1';
import { savedPositionV1 } from './savedPositionV1';

const db = makeQueryDbVersion({
  models: { game, savedPosition: savedPositionV1 },
});

export const humanV2 = upgradeActor({
  from: human,
  version: 2,
  db,
  exposedModels: db.models,
  selections: {
    game: db.findMany(game, {
      where: { RAW: (row, { eq }) => eq(row.id, aggregateGameId) },
    }),
    savedPosition: db.findMany(savedPositionV1, {
      where: { RAW: (row, { eq }) => eq(row.gameId, aggregateGameId) },
    }),
  },
  contracts: { savePosition: savePositionV1 },
  guards: {
    savePosition: ({ aggregateId, payload }) =>
      gameIdFromAddress(aggregateId) !== payload.gameId
        ? Effect.fail(makeZerospinError('game-unavailable'))
        : Effect.void,
  },
});
