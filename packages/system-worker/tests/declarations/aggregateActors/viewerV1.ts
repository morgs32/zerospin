import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { receiveCommandV1 } from '../contracts/receiveCommandV1.ts';

const accountQueries = makeQueryDbVersion({ models: {} });

export const viewerV1 = makeAggregateActorRelease(
  { name: 'viewer' },
  {
    version: 1,
    db: accountQueries,
    exposedModels: {},
    authentication: {
      credentialsSchema: Schema.Struct({ userId: Schema.String }),
      authenticate: ({ aggregateId, credentials }) =>
        Effect.succeed({ aggregateId, ...credentials }),
    },
    selections: {},
    contracts: { receiveCommand: receiveCommandV1 },
  },
);
