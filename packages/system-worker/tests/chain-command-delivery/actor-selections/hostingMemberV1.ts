import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { sql } from 'drizzle-orm';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryDb as db } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';
import { authentication } from '../../declarations/repositoryAuthentication.ts';

import { listOrganizationsV1 } from './listOrganizationsV1.ts';
import { serviceTransferV1 } from './serviceTransferV1.ts';
import { checkTransfer } from './transferRepository.ts';

export const hostingMemberV1 = makeActor({
  definition: defineServiceActor({ name: 'member' }),
  version: 1,
  db,
  authentication,
  exposedModels: { repository: repositoryV1 },
  session: {},
  contracts: {
    transfer: serviceTransferV1,
    listOrganizations: listOrganizationsV1,
  },
  guards: { transfer: checkTransfer },
  deprecated: { contracts: {} },
  selections: {
    repository: db.findMany(repositoryV1, {
      where: {
        owner: { admin: { eq: sql.placeholder('userId') } },
        name: { ne: 'hidden' },
      },
    }),
    organization: db.findMany(organizationV1, {
      where: { admin: { eq: sql.placeholder('userId') } },
    }),
  },
});
