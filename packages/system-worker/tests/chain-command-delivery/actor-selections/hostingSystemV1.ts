import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryDb as db } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';

import { checkSystemEdit } from './editRepository.ts';
import { serviceEditV1 } from './serviceEditV1.ts';

export const hostingSystemV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    organization: db.findMany(organizationV1),
    repository: db.findMany(repositoryV1, {
      where: { owner: { admin: 'alice' } },
    }),
  },
  contracts: { edit: serviceEditV1 },
  guards: { edit: checkSystemEdit },
});
