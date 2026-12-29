import type {
  ResourceChangeKeySchema,
  ResourceChangeRowSchema,
} from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeTable, primitives } from '@zerospin/shapes';

import { resourceChangeIndex } from './resourceChangeIndex.js';

export type IResourceBranchCursor = typeof ResourceChangeKeySchema.Type;

export type IResourceBranchCheckpoint = {
  caughtUpThrough: number;
  dispositionChainHash: string;
};

export type IResourceBranchRow = typeof ResourceChangeRowSchema.Type;

export type IResourceBranchPage = {
  rows: readonly IResourceBranchRow[];
  checkpoint: IResourceBranchCheckpoint | null;
};

export const resourceBranchDbConfig = makeDbConfig({
  tables: {
    resourceChangeIndex,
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
