import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { sql } from 'drizzle-orm';

import { repositoryDb as db } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';
import { authentication } from '../../declarations/repositoryAuthentication.ts';

import { aggregateTransferV1 } from './aggregateTransferV1.ts';
import { checkTransfer } from './transferRepository.ts';

export const accountMemberV1 = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  db,
  authentication,
  exposedModels: { repository: repositoryV1 },
  session: {},
  contracts: { transfer: aggregateTransferV1 },
  guards: { transfer: checkTransfer },
  deprecated: { contracts: {} },
  selections: {
    repository: db.findMany(repositoryV1, {
      where: {
        owner: { admin: { eq: sql.placeholder('userId') } },
        name: { ne: 'hidden' },
      },
    }),
  },
});
