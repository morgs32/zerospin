import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { sql } from 'drizzle-orm';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryDb as db } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';
import { authentication } from '../../declarations/repositoryAuthentication.ts';

import { aggregateEditV1 } from './aggregateEditV1.ts';
import { checkEditor } from './editRepository.ts';

export const accountEditorV1 = makeActor({
  definition: defineAggregateActor({ name: 'editor' }),
  version: 1,
  db,
  authentication,
  selections: {
    organization: db.findMany(organizationV1),
    repository: db.findMany(repositoryV1, {
      where: { owner: { admin: sql.placeholder('userId') } },
    }),
  },
  contracts: { edit: aggregateEditV1 },
  guards: { edit: checkEditor },
});
