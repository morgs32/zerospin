import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives, type IAnyTables } from '@zerospin/shapes';
import { invocationDbConfig } from '@zerospin/system-worker/externalOperations/invocationDbConfig';
import { resourceBranchDbConfig } from '@zerospin/system-worker/resourceBranch/resourceBranch';
import { evaluatedServiceCommandShape } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';

export const serviceVersionRepoDbConfig = makeDbConfig({
  tables: {
    materializationHead: makeTable({
      name: 'materializationHead',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        serviceIndex: primitives.integer(),
        dispositionChainHash: primitives.text(),
      },
    }),
    ...resourceBranchDbConfig.tables,
    ...invocationDbConfig.tables,
    serviceVersionChainOutbox: makeTable({
      name: 'serviceVersionChainOutbox',
      shape: evaluatedServiceCommandShape,
    }),
  } satisfies IAnyTables,
});
