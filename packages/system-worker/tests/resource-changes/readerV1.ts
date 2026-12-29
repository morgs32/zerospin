import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { sql } from 'drizzle-orm';

import { organizationV1 } from '../declarations/models/organizationV1.ts';
import { repositoryDb as db } from '../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../declarations/models/repositoryV1.ts';
import { authentication } from '../declarations/repositoryAuthentication.ts';

export const readerV1 = makeActor({
  definition: defineAggregateActor({ name: 'reader' }),
  version: 1,
  authentication,
  db,
  session: {
    exposedModels: { organization: organizationV1, repository: repositoryV1 },
  },
  selections: {
    organization: db.findMany(organizationV1, {
      where: { admin: { eq: sql.placeholder('userId') } },
    }),
    repository: db.findMany(repositoryV1, {
      where: { owner: { admin: { eq: sql.placeholder('userId') } } },
      orderBy: { id: 'desc' },
      limit: 100,
    }),
  },
  contracts: {},
});
