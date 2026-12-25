import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { addListItemV1 } from './addListItemV1';
import { listItemV1 } from './listItemV1';

const db = makeQueryDbVersion({ models: { listItem: listItemV1 } });
export const listSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: { listItem: db.findMany(db.models.listItem) },
  contracts: { addListItem: addListItemV1 },
});
