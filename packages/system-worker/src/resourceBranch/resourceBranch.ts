import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeTable, primitives } from '@zerospin/shapes';

export type IResourceBranchCursor = {
  lastIndex: number;
  modelName: string;
  resourceId: string;
};

export type IResourceBranchCheckpoint = {
  caughtUpThrough: number;
  dispositionChainHash: string;
};

export type IResourceBranchRow = IResourceBranchCursor &
  ({ deleted: true; resource: null } | { deleted: false; resource: string });

export type IResourceBranchPage = {
  rows: readonly IResourceBranchRow[];
  checkpoint: IResourceBranchCheckpoint | null;
};

export const resourceBranchDbConfig = makeDbConfig({
  tables: {
    resourceChangeIndex: makeTable({
      name: 'resourceChangeIndex',
      shape: {
        modelName: primitives.text(),
        resourceId: primitives.text(),
        lastIndex: primitives.integer(),
        deleted: primitives.boolean(),
        // Staged until the complete resource import can satisfy cross-page references.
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
  },
});

/** Update the change index in the transaction that commits these command operations. */
export function recordResourceChanges(
  tx: ITx,
  index: number,
  operations: readonly (
    | { operationName: 'external' | 'command' }
    | {
        operationName: 'create' | 'move' | 'update' | 'delete';
        modelName: string;
        resourceId: string;
      }
  )[],
) {
  // Model references use NO ACTION. Each changed resource has an explicit command operation.
  const { resourceChangeIndex } = resourceBranchDbConfig.schema;
  for (const operation of operations) {
    if (!('resourceId' in operation)) {
      continue;
    }
    const { modelName, resourceId } = operation;
    const change = {
      lastIndex: index,
      deleted: operation.operationName === 'delete',
    };
    tx.insert(resourceChangeIndex)
      .values({ modelName, resourceId, ...change })
      .onConflictDoUpdate({
        target: [resourceChangeIndex.modelName, resourceChangeIndex.resourceId],
        set: change,
      })
      .run();
  }
}
