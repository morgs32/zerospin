import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';

import { accountAggregate } from '../../declarations/aggregates/accountAggregate.ts';
import { agentReservationV1 } from '../../declarations/models/agentReservationV1.ts';
import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';

import { accountMemberV1 } from './accountMemberV1.ts';
import { accountSystemV1 } from './accountSystemV1.ts';
import { aggregateTransferV1 } from './aggregateTransferV1.ts';
import { employeeV1 } from './employeeV1.ts';
import { changeOwner } from './transferRepository.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: {
    organization: organizationV1,
    repository: repositoryV1,
    agentReservation: agentReservationV1,
  },
  actors: {
    employee: employeeV1,
    system: accountSystemV1,
    member: accountMemberV1,
  },
  extensions: {
    transfer: makeAggregateContractExtension(aggregateTransferV1, changeOwner),
  },
});
