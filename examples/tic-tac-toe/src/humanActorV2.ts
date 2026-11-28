import { updateAggregateActorRelease } from '@zerospin/core/aggregateActor/updateAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { savePositionV1 } from './contracts/savePositionV1';
import { game } from './gameV1';
import { aggregateGameId, human } from './humanActorV1';
import { savedPositionV1 } from './savedPositionV1';

const db = makeQueryDbVersion({
  models: { game, savedPosition: savedPositionV1 },
});

export const humanV2 = updateAggregateActorRelease(human, {
  version: 2,
  db,
  exposedModels: db.models,
  selections: {
    game: db.query.game.findMany({
      where: { RAW: (row, { eq }) => eq(row.id, aggregateGameId) },
    }),
    savedPosition: db.query.savedPosition.findMany({
      where: { RAW: (row, { eq }) => eq(row.gameId, aggregateGameId) },
    }),
  },
  contracts: { savePosition: savePositionV1 },
});
