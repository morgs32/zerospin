import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';

import { organizationV1 } from '../declarations/models/organizationV1.ts';
import { repositoryDb as db } from '../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../declarations/models/repositoryV1.ts';

import { seedV1 } from './seedV1.ts';

export const systemV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    organization: db.findMany(organizationV1),
    repository: db.findMany(repositoryV1),
  },
  contracts: { seed: seedV1 },
});
