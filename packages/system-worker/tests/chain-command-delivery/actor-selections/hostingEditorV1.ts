import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { sql } from 'drizzle-orm';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryDb as db } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';
import { authentication } from '../../declarations/repositoryAuthentication.ts';

import { checkEditor } from './editRepository.ts';
import { serviceEditV1 } from './serviceEditV1.ts';

export const hostingEditorV1 = makeActor({
  definition: defineServiceActor({ name: 'editor' }),
  version: 1,
  db,
  authentication,
  selections: {
    organization: db.findMany(organizationV1),
    repository: db.findMany(repositoryV1, {
      where: { owner: { admin: sql.placeholder('userId') } },
    }),
  },
  contracts: { edit: serviceEditV1 },
  guards: { edit: checkEditor },
});
