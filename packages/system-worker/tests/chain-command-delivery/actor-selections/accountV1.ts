import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';

import { accountAggregate } from '../../declarations/aggregates/accountAggregate.ts';
import { receiveCommandExtensionV1 } from '../../declarations/contracts/receiveCommandExtensionV1.ts';
import { receiveCommandV1 } from '../../declarations/contracts/receiveCommandV1.ts';
import { agentReservationV1 } from '../../declarations/models/agentReservationV1.ts';
import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { receivedCommandV1 } from '../../declarations/models/receivedCommandV1.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';

import { accountEditorV1 } from './accountEditorV1.ts';
import { accountMemberV1 } from './accountMemberV1.ts';
import { aggregateTransferOwnershipV1 } from './aggregateTransferOwnershipV1.ts';
import { aggregateTransferV1 } from './aggregateTransferV1.ts';
import { employeeV1 } from './employeeV1.ts';
import { changeOwner, changeOwnerAfterRename } from './transferRepository.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: {
    organization: organizationV1,
    repository: repositoryV1,
    receivedCommand: receivedCommandV1,
    agentReservation: agentReservationV1,
  },
  contracts: { receiveCommand: receiveCommandV1 },
  actors: {
    employee: employeeV1,
    editor: accountEditorV1,
    member: accountMemberV1,
  },
  extensions: {
    receiveCommand: receiveCommandExtensionV1,
    transfer: makeAggregateContractExtension(
      aggregateTransferV1,
      changeOwnerAfterRename,
    ),
    transferOwnership: makeAggregateContractExtension(
      aggregateTransferOwnershipV1,
      changeOwner,
    ),
  },
});
