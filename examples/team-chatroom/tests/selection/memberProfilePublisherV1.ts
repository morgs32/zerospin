import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { exposed } from './exposedProfileV1.ts';
import { profile } from './profileV1.ts';

const db = sdk.makeQueryDbVersion({ models: { profile } });
export const memberProfilePublisherV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'memberProfilePublisher' }),
  version: 1,
  subscribable: true,
  db,
  exposedModels: { profile: exposed },
  selections: {
    profile: db.findMany(profile, {
      where: { organizationId: { eq: sql.placeholder('aggregateId') } },
    }),
  },
});
