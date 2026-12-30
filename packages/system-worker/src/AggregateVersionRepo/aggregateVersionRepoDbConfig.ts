import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives, type IAnyTables } from '@zerospin/shapes';

import { evaluatedAggregateCommandShape } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import { invocationDbConfig } from '../externalOperations/invocationDbConfig.js';
import { aggregateSelectionDbConfig } from '../makeSelectionFanoutQueue/selectionStorage.js';
import { resourceBranchDbConfig } from '../resourceBranch/resourceBranch.js';

export const aggregateVersionRepoDbConfig = makeDbConfig({
  tables: {
    materializationHead: makeTable({
      name: 'materializationHead',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        aggregateIndex: primitives.integer(),
        dispositionChainHash: primitives.text(),
      },
    }),
    ...resourceBranchDbConfig.tables,
    ...aggregateSelectionDbConfig.tables,
    ...invocationDbConfig.tables,
    aggregateVersionChainOutbox: makeTable({
      name: 'aggregateVersionChainOutbox',
      shape: evaluatedAggregateCommandShape,
    }),
  } satisfies IAnyTables,
});
