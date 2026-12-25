import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { createFolderV1 } from './createFolderV1.ts';
import { draftV1 } from './draftV1.ts';
import { folderV1 } from './folderV1.ts';

const db = makeQueryDbVersion({ models: { draft: draftV1, folder: folderV1 } });
export const mailboxSystemV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  contracts: { createFolder: createFolderV1 },
  selections: { folder: db.findMany(folderV1), draft: db.findMany(draftV1) },
});
