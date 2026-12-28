import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { exposed } from './exposedProfileV1.ts';
import { profile } from './profileV1.ts';

const db = sdk.makeQueryDbVersion({ models: { profile } });
export const memberProfiles = server.makeActor({
  definition: server.defineServiceActor({ name: 'memberProfiles' }),
  version: 1,
  db,
  publication: { exposedModels: { profile: exposed } },
  selections: {
    profile: db.findMany(profile, {
      where: { organizationId: { eq: sql.placeholder('aggregateId') } },
    }),
  },
});
