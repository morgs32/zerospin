import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authorIdentity } from './authorIdentity.ts';
import { createDraftV1 } from './createDraftV1.ts';
import { draftV1 } from './draftV1.ts';
import { editDraftV1 } from './editDraftV1.ts';
import { folderV1 } from './folderV1.ts';

const db = makeQueryDbVersion({ models: { draft: draftV1, folder: folderV1 } });
export const authorV1 = makeActor({
  definition: defineAggregateActor({ name: 'author' }),
  version: 1,
  db,
  authentication: {
    identity: authorIdentity,
    credentialsSchema: Schema.String,
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: { userId: credentials }, claims: {} }),
  },
  authorize: () => Effect.void,
  exposedModels: { draft: draftV1 },
  session: {},
  contracts: { createDraft: createDraftV1, editDraft: editDraftV1 },
  selections: {
    draft: db.findMany(draftV1, {
      where: { folder: { ownerId: { eq: sql.placeholder('userId') } } },
    }),
  },
});
