import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives, type IAnyTables } from '@zerospin/shapes';

import { invocationDbConfig } from '../externalOperations/invocationDbConfig.js';
import { selectionDbConfig } from '../makeSelectionFanoutQueue/selectionStorage.js';
import { resourceBranchDbConfig } from '../resourceBranch/resourceBranch.js';
import { evaluatedServiceCommandShape } from '../ServiceVersionChain/evaluatedServiceCommand.js';

export const serviceVersionRepoDbConfig = makeDbConfig({
  tables: {
    ...commandScheduleDbConfig.tables,
    materializationHead: makeTable({
      name: 'materializationHead',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        serviceIndex: primitives.integer(),
        dispositionChainHash: primitives.text(),
      },
    }),
    ...resourceBranchDbConfig.tables,
    ...selectionDbConfig.tables,
    ...invocationDbConfig.tables,
    serviceVersionChainOutbox: makeTable({
      name: 'serviceVersionChainOutbox',
      shape: evaluatedServiceCommandShape,
    }),
  } satisfies IAnyTables,
});
