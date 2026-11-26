import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives, type IAnyTables } from '@zerospin/shapes';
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
    resourceChanges: makeTable({
      name: 'resourceChanges',
      shape: {
        modelName: primitives.text(),
        resourceId: primitives.text(),
        lastIndex: primitives.integer(),
        deleted: primitives.boolean(),
        // Only populated while importing a branch, before cross-page references resolve.
        pendingResource: primitives.text({ nullable: true }),
      },
      indexes: [
        {
          name: 'resource_change_identity',
          columns: ['modelName', 'resourceId'],
          unique: true,
        },
        {
          name: 'resource_change_page',
          columns: ['lastIndex', 'modelName', 'resourceId'],
        },
      ],
    }),
    branchImport: makeTable({
      name: 'branchImport',
      shape: {
        acknowledged: primitives.boolean({ defaultValue: false }),
        singletonId: primitives.integer({ primaryKey: true }),
        lastIndex: primitives.integer({ nullable: true }),
        modelName: primitives.text({ nullable: true }),
        resourceId: primitives.text({ nullable: true }),
        caughtUpThrough: primitives.integer({ nullable: true }),
        dispositionChainHash: primitives.text({ nullable: true }),
      },
    }),
    serviceVersionChainOutbox: makeTable({
      name: 'serviceVersionChainOutbox',
      shape: evaluatedServiceCommandShape,
    }),
  } satisfies IAnyTables,
});
