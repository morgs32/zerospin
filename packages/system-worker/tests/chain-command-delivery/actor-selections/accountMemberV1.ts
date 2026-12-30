import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { sql } from 'drizzle-orm';

import { repositoryDb as db } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';
import { authentication } from '../../declarations/repositoryAuthentication.ts';

import { aggregateTransferOwnershipV1 } from './aggregateTransferOwnershipV1.ts';
import { aggregateTransferV1 } from './aggregateTransferV1.ts';
import { checkTransfer } from './transferRepository.ts';

export const accountMemberV1 = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  db,
  authentication,
  exposedModels: { repository: repositoryV1 },
  session: {},
  contracts: {
    transfer: aggregateTransferV1,
    transferOwnership: aggregateTransferOwnershipV1,
  },
  guards: { transfer: checkTransfer, transferOwnership: checkTransfer },
  selections: {
    repository: db.findMany(repositoryV1, {
      where: {
        owner: { admin: { eq: sql.placeholder('userId') } },
        name: { ne: 'hidden' },
      },
    }),
  },
});
