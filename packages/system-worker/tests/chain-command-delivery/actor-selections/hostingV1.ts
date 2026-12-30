import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeService } from '@zerospin/core/service/make/makeService';

import { agentReservationV1 } from '../../declarations/models/agentReservationV1.ts';
import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';

import { hostingEditorV1 } from './hostingEditorV1.ts';
import { hostingMemberV1 } from './hostingMemberV1.ts';
import { organizationExportV1 } from './organizationExportV1.ts';
import { serviceTransferOwnershipV1 } from './serviceTransferOwnershipV1.ts';
import { serviceTransferV1 } from './serviceTransferV1.ts';
import { changeOwner, changeOwnerAfterRename } from './transferRepository.ts';

export const hostingV1 = makeService({
  definition: { name: 'hosting' },
  version: 1,
  models: {
    organization: organizationV1,
    organizationExport: organizationExportV1,
    repository: repositoryV1,
    agentReservation: agentReservationV1,
  },
  actors: { editor: hostingEditorV1, member: hostingMemberV1 },
  extensions: {
    transfer: makeServiceContractExtension(
      serviceTransferV1,
      changeOwnerAfterRename,
    ),
    transferOwnership: makeServiceContractExtension(
      serviceTransferOwnershipV1,
      changeOwner,
    ),
  },
});
