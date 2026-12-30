import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { sql } from 'drizzle-orm';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryDb } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';
import { authentication } from '../../declarations/repositoryAuthentication.ts';

import { exportOrganizationsV1 } from './exportOrganizationsV1.ts';
import { organizationExportV1 } from './organizationExportV1.ts';
import { serviceTransferOwnershipV1 } from './serviceTransferOwnershipV1.ts';
import { serviceTransferV1 } from './serviceTransferV1.ts';
import { checkTransfer } from './transferRepository.ts';

const db = makeQueryDbVersion({
  models: { ...repositoryDb.models, organizationExport: organizationExportV1 },
});

export const hostingMemberV1 = makeActor({
  definition: defineServiceActor({ name: 'member' }),
  version: 1,
  db,
  authentication,
  exposedModels: { repository: repositoryV1 },
  session: {},
  contracts: {
    transfer: serviceTransferV1,
    transferOwnership: serviceTransferOwnershipV1,
    exportOrganizations: exportOrganizationsV1,
  },
  guards: { transfer: checkTransfer, transferOwnership: checkTransfer },
  selections: {
    repository: db.findMany(repositoryV1, {
      where: {
        owner: { admin: { eq: sql.placeholder('userId') } },
        name: { ne: 'hidden' },
      },
    }),
    organizationExport: db.findMany(organizationExportV1, {
      where: { requestedBy: { eq: sql.placeholder('userId') } },
    }),
    organization: db.findMany(organizationV1, {
      where: { admin: { eq: sql.placeholder('userId') } },
    }),
  },
});
