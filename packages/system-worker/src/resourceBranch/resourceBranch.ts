import {
  ResourceChangeKeySchema,
  type ResourceChangeRowSchema,
} from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { resourceChangeIndex } from './resourceChangeIndex.js';

export type IResourceBranchCursor = typeof ResourceChangeKeySchema.Type;

export type IResourceBranchCheckpoint = {
  caughtUpThrough: number;
  dispositionChainHash: string;
};

export const BranchScheduleReadSchema = Schema.Struct({
  afterKey: Schema.NullOr(Schema.NonEmptyString),
  checkpoint: Schema.Struct({
    caughtUpThrough: ResourceChangeKeySchema.fields.lastIndex,
    dispositionChainHash: Schema.NonEmptyString,
  }),
});

export type IBranchScheduleRead = typeof BranchScheduleReadSchema.Type;
export type IBranchScheduleRow =
  typeof commandScheduleDbConfig.schema.commandSchedules.$inferSelect;

export type IResourceBranchRow = typeof ResourceChangeRowSchema.Type;

export type IResourceBranchPage = {
  rows: readonly IResourceBranchRow[];
  checkpoint: IResourceBranchCheckpoint | null;
  hasPendingSchedules?: true;
  schedulePage?: { rows: readonly IBranchScheduleRow[]; next: string | null };
};

export const resourceBranchDbConfig = makeDbConfig({
  tables: {
    resourceChangeIndex,
    stagedBranchSchedules: makeTable({
      name: 'stagedBranchSchedules',
      shape: commandScheduleDbConfig.tables.commandSchedules.shape,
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
