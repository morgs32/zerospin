import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { exposed } from '../selection/exposedProfileV1.ts';
import { organizationAggregate } from '../selection/mutualDefinitions.ts';
import { profile } from '../selection/profileV1.ts';

import { directoryPublisherV1 } from './directoryPublisherV1.ts';

export const directorySubscriptions = {
  directoryPublisher: {
    aggregate: organizationAggregate,
    version: 1,
    actor: directoryPublisherV1,
  },
} as const;

const db = makeQueryDbVersion({
  models: { profile },
  subscriptions: directorySubscriptions,
});
const members = db.config.relations.membership.table;
const profilePrefix = profile.abbreviation + '_';

export const memberProfilePublisherV1 = makeActor({
  definition: defineServiceActor({ name: 'memberProfilePublisher' }),
  version: 1,
  db,
  subscribable: true,
  exposedModels: { profile: exposed },
  selections: {
    profile: db.findMany(profile, {
      where: {
        RAW: row => sql`exists (
          select 1 from ${members}
          where ${members.organizationId} = ${sql.placeholder('aggregateId')}
          and ${row.id} = ${profilePrefix} || ${members.userId}
        )`,
      },
    }),
  },
});
