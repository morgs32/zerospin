import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { sql } from 'drizzle-orm';

import { aggregateTransferV1 } from './aggregateTransferV1.ts';
import { repositoryDb as db } from './repositoryDb.ts';
import { repositoryV1 } from './repositoryV1.ts';
import { authentication, checkTransfer } from './transferRepository.ts';

export const accountMemberV1 = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  db,
  authentication,
  session: { exposedModels: { repository: repositoryV1 } },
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
