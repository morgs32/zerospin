import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeResourceFromEncodedRow } from '@zerospin/core/Node/resourceEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Schema from 'effect/Schema';

import {
  resourceBranchDbConfig,
  type IResourceBranchCursor,
  type IResourceBranchPage,
  type IResourceBranchRow,
} from './resourceBranch.js';

const position = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);
export const resourcePageRequest = Schema.Struct({
  cursor: Schema.NullOr(
    Schema.Struct({
      lastIndex: position,
      modelName: Schema.NonEmptyString,
      resourceId: Schema.NonEmptyString,
    }),
  ),
  index: Schema.UndefinedOr(position),
});

interface IMaterializationHead {
  table: SQLiteTable & {
    singletonId: AnySQLiteColumn<{ data: number }>;
    dispositionChainHash: AnySQLiteColumn<{ data: string }>;
  };
  index: AnySQLiteColumn<{ data: number }>;
  genesisHash: () => string;
}

/**
 * A predecessor returns current resources and deletions in change order.
 * The last page binds the imported state to its inclusive command checkpoint.
 *
 * 1. Read changes and the head together.
 * 2. Encode a bounded page in cursor order.
 * 3. Attach the checkpoint only when the stream is exhausted.
 */
export function readResourceChangePage(
  db: IDb,
  models: IAnyModels,
  cursor: IResourceBranchCursor | null,
  materialization: IMaterializationHead,
  validateHead: (index: number, branchThrough: number | null) => void,
): IResourceBranchPage {
  return db.transaction(tx => {

    // 1 — A resource can change again during import. Its newer index moves it
    // past the previous cursor so the receiver can replace the staged copy.
    const { head, changes } = readChangeIndex(tx, cursor, materialization);
    validateHead(head.index, head.branchThrough);
    const candidates = changes.slice(0, 64);
    const liveByModel = Map.groupBy(
      candidates.filter(change => !change.deleted),
      change => change.modelName,
    );
    const modelPages = new Map<string, ReturnType<typeof readModelPage>>();
    const rows: IResourceBranchRow[] = [];
    const checkpoint = {
      caughtUpThrough: head.index,
      dispositionChainHash: head.dispositionChainHash,
    };
    const encoder = new TextEncoder();
    const encodedBytes = (value: unknown) =>
      encoder.encode(JSON.stringify(value)).byteLength;
    // Include the page framing, commas, escaped resource JSON and cursor fields.
    let bytes = encodedBytes({ rows: [], checkpoint: null });

    // 2 — Read live rows by model in this same transaction. Keep deletions in
    // the stream so a later page can retire a previously staged resource.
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
      bytes += encodedBytes(row) + (rows.length === 0 ? 0 : 1);
      if (bytes > 1_048_576) {
        if (rows.length > 0) return { rows, checkpoint: null };
        // An indivisible resource must advance the cursor even when it exceeds the page budget.
        return { rows: [row], checkpoint: null };
      }
      rows.push(row);
    }

    // 3 — A final row may fit with a null checkpoint. Send the checkpoint on
    // the next page if it would otherwise exceed the byte budget.
    if (
      changes.length > 64 ||
      bytes + encodedBytes(checkpoint) - encodedBytes(null) > 1_048_576
    ) {
      return { rows, checkpoint: null };
    }
    return { rows, checkpoint };
  });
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

function readChangeIndex(
  tx: ITx,
  cursor: IResourceBranchCursor | null,
  materialization: IMaterializationHead,
) {
  const { resourceChangeIndex, branchImport } = resourceBranchDbConfig.schema;
  const materializationHead = materialization.table;
  const page = tx
    .select({
      lastIndex: resourceChangeIndex.lastIndex,
      modelName: resourceChangeIndex.modelName,
      resourceId: resourceChangeIndex.resourceId,
      deleted: resourceChangeIndex.deleted,
    })
    .from(resourceChangeIndex)
    .where(
      cursor === null
        ? undefined
        : sql`(${resourceChangeIndex.lastIndex}, ${resourceChangeIndex.modelName}, ${resourceChangeIndex.resourceId}) > (${cursor.lastIndex}, ${cursor.modelName}, ${cursor.resourceId})`,
    )
    .orderBy(
      asc(resourceChangeIndex.lastIndex),
      asc(resourceChangeIndex.modelName),
      asc(resourceChangeIndex.resourceId),
    )
    .limit(65)
    .as('page');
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
