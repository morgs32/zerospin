import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeEncodedRowFromResource } from '@zerospin/core/Node/resourceEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { getColumnTable, isNotNull, sql } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { isEqual, mapValues } from 'es-toolkit';

import {
  resourceBranchDbConfig,
  type IResourceBranchCheckpoint,
  type IResourceBranchCursor,
  type IResourceBranchPage,
} from './resourceBranch.js';

const { branchImport, resourceChangeIndex, stagedBranchSchedules } =
  resourceBranchDbConfig.schema;

export function readBranchImport(db: IDb): {
  acknowledged: boolean;
  cursor: IResourceBranchCursor | null;
  checkpoint: IResourceBranchCheckpoint | null;
} {
  const row = db.select().from(branchImport).get();
  if (row === undefined) {
    return { cursor: null, checkpoint: null, acknowledged: false };
  }
  const {
    lastIndex,
    modelName,
    resourceId,
    caughtUpThrough,
    dispositionChainHash,
  } = row;
  return {
    acknowledged: row.acknowledged,
    cursor:
      lastIndex !== null && modelName !== null && resourceId !== null
        ? { lastIndex, modelName, resourceId }
        : null,
    checkpoint:
      caughtUpThrough !== null && dispositionChainHash !== null
        ? { caughtUpThrough, dispositionChainHash }
        : null,
  };
}

/**
 * AggregateVersionRepo and ServiceVersionRepo import predecessor resources
 * inside the startup gate. Only the final page carries a materialization head.
 *
 * 1. Check the expected cursor.
 * 2. Stage changes and install the final state.
 * 3. Save progress in the same transaction.
 */
export function importBranchPage(
  db: IDb,
  models: IAnyModels,
  expectedCursor: IResourceBranchCursor | null,
  page: IResourceBranchPage,
  indexColumn: AnySQLiteColumn<{ data: number }>,
) {
  db.transaction(tx => {
    // 1 — A delayed page must never overwrite a later page or a completed import.
    const progress = readBranchImport(tx);
    if (
      progress.checkpoint !== null ||
      !isEqual(progress.cursor, expectedCursor)
    ) {
      return;
    }

    // 2 — One command may span pages. A unique value may move between rows,
    // and a referenced resource can arrive after its dependent.
    stageResourceChanges(tx, models, page.rows);
    const checkpoint = page.checkpoint;
    if (checkpoint !== null) {
      installStagedResources(tx, models, checkpoint, indexColumn);
      if (page.hasPendingSchedules) {
        tx.insert(commandScheduleDbConfig.schema.commandSchedules)
          .select(tx.select().from(stagedBranchSchedules))
          .run();
        tx.delete(stagedBranchSchedules).run();
      }
      tx.update(resourceChangeIndex)
        .set({ pendingResource: null })
        .where(isNotNull(resourceChangeIndex.pendingResource))
        .run();
    }

    // 3 — The last page may contain only the checkpoint. Keep the previous
    // resource cursor in that case so recovery sees both facts together.
    const last = page.rows.at(-1) ?? expectedCursor;
    const state = {
      lastIndex: last?.lastIndex ?? null,
      modelName: last?.modelName ?? null,
      resourceId: last?.resourceId ?? null,
      caughtUpThrough: checkpoint?.caughtUpThrough ?? null,
      dispositionChainHash: checkpoint?.dispositionChainHash ?? null,
    };
    tx.insert(branchImport)
      .values({ singletonId: 1, ...state })
      .onConflictDoUpdate({ target: branchImport.singletonId, set: state })
      .run();
  });
}

export function stageResourceChanges(
  tx: ITx,
  models: IAnyModels,
  rows: IResourceBranchPage['rows'],
) {
  for (const row of rows) {
    const { modelName, resourceId, lastIndex, deleted } = row;
    const model = models[modelName];
    if (!model) throw makeZerospinError('branch-model-missing');
    let pendingResource = null;
    if (!row.deleted) {
      const encoded = makeEncodedRowFromResource(
        JSON.parse(row.resource),
        model,
      );
      if (encoded.id !== resourceId) {
        throw makeZerospinError('branch-resource-invalid');
      }
      // Store the SQLite column values for one set-based install per model.
      pendingResource = JSON.stringify(
        mapValues(encoded, value =>
          value instanceof Date ? value.getTime() : value,
        ),
      );
    }
    const change = { lastIndex, deleted, pendingResource };
    tx.insert(resourceChangeIndex)
      .values({ modelName, resourceId, ...change })
      .onConflictDoUpdate({
        target: [resourceChangeIndex.modelName, resourceChangeIndex.resourceId],
        set: change,
      })
      .run();
  }
}

export function installStagedResources(
  tx: ITx,
  models: IAnyModels,
  checkpoint: IResourceBranchCheckpoint,
  indexColumn: AnySQLiteColumn<{ data: number }>,
) {
  tx.run(sql`PRAGMA defer_foreign_keys = ON`);
  for (const model of Object.values(models)) {
    const columns = Object.keys(model.table.shape);
    const names = columns.map(column => sql.identifier(column));
    const values = columns.map(
      column =>
        sql`json_extract(${resourceChangeIndex.pendingResource}, ${'$.' + JSON.stringify(column)})`,
    );
    tx.run(sql`INSERT INTO ${model.drizzleSchema} (${sql.join(names, sql`, `)})
          SELECT ${sql.join(values, sql`, `)} FROM ${resourceChangeIndex}
          WHERE ${resourceChangeIndex.modelName} = ${model.modelName} AND ${resourceChangeIndex.pendingResource} IS NOT NULL`);
  }
  tx.run(sql`INSERT INTO ${getColumnTable(indexColumn)}
    (singletonId, ${sql.identifier(indexColumn.name)}, dispositionChainHash)
    VALUES (1, ${checkpoint.caughtUpThrough}, ${checkpoint.dispositionChainHash})`);
}
