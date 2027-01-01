import { ResourceChangeKeySchema } from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeResourceFromEncodedRow } from '@zerospin/core/Node/resourceEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { and, asc, eq, gt, inArray, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Schema from 'effect/Schema';

import {
  BranchScheduleReadSchema,
  resourceBranchDbConfig,
  type IBranchScheduleRead,
  type IResourceBranchCursor,
  type IResourceBranchPage,
  type IResourceBranchRow,
} from './resourceBranch.js';

export const resourcePageRequest = Schema.Struct({
  cursor: Schema.NullOr(ResourceChangeKeySchema),
  index: Schema.UndefinedOr(ResourceChangeKeySchema.fields.lastIndex),
  schedule: Schema.optionalKey(BranchScheduleReadSchema),
});

interface IMaterializationHead {
  table: SQLiteTable & {
    singletonId: AnySQLiteColumn<{ data: number }>;
    dispositionChainHash: AnySQLiteColumn<{ data: string }>;
  };
  index: AnySQLiteColumn<{ data: number }>;
  genesisHash: () => string;
}

/** Owners page command-derived rows. Only the last page establishes an import checkpoint. */
export function readResourceChangePage(
  db: IDb,
  models: IAnyModels,
  cursor: IResourceBranchCursor | null,
  materialization: IMaterializationHead,
  validateHead: (index: number, branchThrough: number | null) => void,
  schedule?: IBranchScheduleRead,
  includeSchedules = false,
): IResourceBranchPage {
  return db.transaction(tx => {
    const { head, changes } = readBranchKeys(tx, cursor, materialization);
    validateHead(head.index, head.branchThrough);
    const checkpoint = {
      caughtUpThrough: head.index,
      dispositionChainHash: head.dispositionChainHash,
    };
    const { commandSchedules } = commandScheduleDbConfig.schema;
    if (schedule) {
      if (
        schedule.checkpoint.caughtUpThrough !== checkpoint.caughtUpThrough ||
        schedule.checkpoint.dispositionChainHash !==
          checkpoint.dispositionChainHash
      ) {
        throw makeZerospinError('branch-schedule-checkpoint-changed');
      }
      const candidates = tx
        .select()
        .from(commandSchedules)
        .where(
          schedule.afterKey === null
            ? undefined
            : gt(commandSchedules.key, schedule.afterKey),
        )
        .orderBy(asc(commandSchedules.key))
        .limit(pageSize + 1)
        .all();
      const rows: typeof candidates = [];
      const encoder = new TextEncoder();
      const frameBytes = encoder.encode(
        JSON.stringify({
          rows: [],
          checkpoint: null,
          schedulePage: { rows: [], next: null },
        }),
      ).byteLength;
      let bytes = frameBytes;
      for (const row of candidates.slice(0, pageSize)) {
        const rowBytes =
          encoder.encode(JSON.stringify(row)).byteLength +
          (rows.length ? 1 : 0);
        const cursorBytes =
          rows.length + 1 < candidates.length
            ? encoder.encode(JSON.stringify(row.key)).byteLength - 4
            : 0;
        if (rows.length > 0 && bytes + rowBytes + cursorBytes > maxPageBytes)
          break;
        bytes += rowBytes;
        rows.push(row);
      }
      return {
        rows: [],
        checkpoint: null,
        schedulePage: {
          rows,
          next: rows.length < candidates.length ? rows.at(-1)!.key : null,
        },
      };
    }
    const hasPendingSchedules =
      includeSchedules &&
      tx.select({ key: commandSchedules.key }).from(commandSchedules).get() !==
        undefined;
    return encodeResourcePage<IResourceBranchPage>({
      tx,
      models,
      changes,
      page: (rows, next) => ({
        rows,
        checkpoint: next === null ? checkpoint : null,
        ...(next === null && hasPendingSchedules
          ? { hasPendingSchedules: true }
          : {}),
      }),
      allowOversizedRow: true,
    });
  });
}

export const pageSize = 64;
const maxPageBytes = 1_048_576;

/** A changed row moves past the previous cursor, even across a tie spanning pages. */
export function changeKeyQuery(
  tx: ITx,
  cursor: IResourceBranchCursor | null,
  range?: SQL,
  limit = pageSize + 1,
) {
  const { resourceChangeIndex } = resourceBranchDbConfig.schema;
  const { lastIndex, modelName, resourceId, deleted } = resourceChangeIndex;
  return tx
    .select({ lastIndex, modelName, resourceId, deleted })
    .from(resourceChangeIndex)
    .where(
      and(
        range,
        cursor === null
          ? undefined
          : sql`(${lastIndex}, ${modelName}, ${resourceId}) > (${cursor.lastIndex}, ${cursor.modelName}, ${cursor.resourceId})`,
      ),
    )
    .orderBy(asc(lastIndex), asc(modelName), asc(resourceId))
    .limit(limit);
}

function readBranchKeys(
  tx: ITx,
  cursor: IResourceBranchCursor | null,
  materialization: IMaterializationHead,
) {
  const { branchImport } = resourceBranchDbConfig.schema;
  const materializationHead = materialization.table;
  const page = changeKeyQuery(tx, cursor).as('page');
  // The singleton anchor returns a checkpoint even when the final page has no rows.
  const indexed = tx
    .select({
      change: {
        lastIndex: page.lastIndex,
        modelName: page.modelName,
        resourceId: page.resourceId,
        deleted: page.deleted,
      },
      index: materialization.index,
      dispositionChainHash: materializationHead.dispositionChainHash,
      branchThrough: branchImport.caughtUpThrough,
    })
    .from(sql`(select 1) as anchor`)
    .leftJoin(materializationHead, eq(materializationHead.singletonId, 1))
    .leftJoin(branchImport, eq(branchImport.singletonId, 1))
    .leftJoin(page, sql`true`)
    .orderBy(asc(page.lastIndex), asc(page.modelName), asc(page.resourceId))
    .all();
  const first = indexed[0]!;
  return {
    head: {
      index: first.index ?? 0,
      dispositionChainHash:
        first.dispositionChainHash ?? materialization.genesisHash(),
      branchThrough: first.branchThrough,
    },
    changes: indexed.flatMap(({ change }) => (change === null ? [] : [change])),
  };
}

/** Share the serialized byte limit, key order and final-page boundary across both reads. */
export function encodeResourcePage<PAGE>(props: {
  tx: ITx;
  models: IAnyModels;
  changes: (IResourceBranchCursor & { deleted: boolean })[];
  page: (
    rows: readonly IResourceBranchRow[],
    next: IResourceBranchCursor | null,
  ) => PAGE;
  allowOversizedRow: boolean;
}): PAGE {
  const { tx, models, changes, page, allowOversizedRow } = props;
  const candidates = changes.slice(0, pageSize);
  const liveByModel = Map.groupBy(
    candidates.filter(change => !change.deleted),
    change => change.modelName,
  );
  const modelPages = new Map<string, ReturnType<typeof readModelPage>>();
  const rows: IResourceBranchRow[] = [];
  const encoder = new TextEncoder();
  const encodedBytes = (value: unknown) =>
    encoder.encode(JSON.stringify(value)).byteLength;
  let bytes = 0;
  for (const change of candidates) {
    let row: IResourceBranchRow;
    if (change.deleted) {
      row = { ...change, deleted: true, resource: null };
    } else {
      let modelPage = modelPages.get(change.modelName);
      if (modelPage === undefined) {
        const ids = liveByModel
          .get(change.modelName)!
          .map(row => row.resourceId);
        modelPage = readModelPage(tx, models, change.modelName, ids);
        modelPages.set(change.modelName, modelPage);
      }
      row = {
        ...change,
        deleted: false,
        resource: modelPage(change.resourceId),
      };
    }
    rows.push(row);
    bytes += encodedBytes(row) + (rows.length === 1 ? 0 : 1);
    if (bytes > maxPageBytes) break;
  }

  // The terminal checkpoint can cost less than repeating a long key in a
  // cursor, or more than a short one. Measure the actual frame in that order.
  if (
    rows.length === changes.length &&
    bytes + encodedBytes(page([], null)) <= maxPageBytes
  ) {
    return page(rows, null);
  }
  for (;;) {
    const last = rows.at(-1)!;
    if (bytes + encodedBytes(page([], last)) <= maxPageBytes) {
      return page(rows, last);
    }
    if (rows.length === 1) {
      // An indivisible owner resource must still advance branch import.
      if (allowOversizedRow) return page(rows, last);
      throw makeZerospinError('projection-resource-too-large');
    }
    rows.pop();
    bytes -= encodedBytes(last) + 1;
  }
}

/** Load a model once. Encode its rows only as they are reached in global cursor order. */
function readModelPage(
  tx: ITx,
  models: IAnyModels,
  modelName: string,
  resourceIds: string[],
) {
  const model = models[modelName];
  if (model === undefined) {
    throw makeZerospinError('branch-model-missing');
  }
  const table = model.drizzleSchema;
  const records = tx
    .select()
    .from(table)
    .where(inArray(table.id, resourceIds))
    .all();
  const byId = new Map<string, (typeof records)[number]>(
    records.map(row => [row.id, row]),
  );
  return (resourceId: string) => {
    const row = byId.get(resourceId);
    if (row === undefined) {
      throw makeZerospinError('branch-resource-missing');
    }
    return JSON.stringify(makeResourceFromEncodedRow(row, model));
  };
}
