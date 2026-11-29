import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { attachmentsV1 } from './attachmentsV1.ts';

export const teamMemberV1 = makeAggregateActorRelease(
  { name: 'teamMember' },
  {
    version: 1,
    db: makeQueryDbVersion({ models: {} }),
    exposedModels: {},
    selections: {},
    contracts: {},
    authentication: {
      credentialsSchema: Schema.Never,
      authenticate: () => Effect.die('This Actor has no connected sessions'),
    },
    http: {
      GET: {
        '/files/:assetId': ({ params }) => attachmentsV1.file(params.assetId),
      },
    },
  },
);
