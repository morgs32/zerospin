import { updateAggregateActorRelease } from '@zerospin/core/aggregateActor/updateAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { savePositionV2 } from './contracts/savePositionV2';
import { game } from './gameV1';
import { aggregateGameId } from './humanActorV1';
import { humanV2 } from './humanActorV2';
import { savedPositionV2 } from './savedPositionV2';

const db = makeQueryDbVersion({
  models: { game, savedPosition: savedPositionV2 },
});

export const humanV3 = updateAggregateActorRelease(humanV2, {
  version: 3,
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
  contracts: { savePosition: savePositionV2 },
});
