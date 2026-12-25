import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { receiveCommandV1 } from '../contracts/receiveCommandV1.ts';

const accountQueries = makeQueryDbVersion({ models: {} });

export const viewerV1 = makeActor({
  definition: defineAggregateActor({ name: 'viewer' }),
  version: 1,
  db: accountQueries,
  models: {},
  authentication: {
    credentialsSchema: Schema.Struct({ userId: Schema.String }),
    authenticate: ({ aggregateId, credentials }) =>
      Effect.succeed({ aggregateId, ...credentials }),
  },
  selections: {},
  contracts: { receiveCommand: receiveCommandV1 },
});
