import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';

import { receiveCommandV1 } from '../../declarations/contracts/receiveCommandV1.ts';
import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryDb as db } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';

import { aggregateEditV1 } from './aggregateEditV1.ts';
import { checkSystemEdit } from './editRepository.ts';

export const accountSystemV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    organization: db.findMany(organizationV1),
    repository: db.findMany(repositoryV1, {
      where: { owner: { admin: 'alice' } },
    }),
  },
  contracts: { edit: aggregateEditV1, receiveCommand: receiveCommandV1 },
  guards: { edit: checkSystemEdit },
});
