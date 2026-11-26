import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeEncodedRowFromResource } from '@zerospin/core/Node/resourceEnvelope';
import { makeZerospinError } from '@zerospin/error';
import type {
  IServiceBranchCheckpoint,
  IServiceResourceCursor,
  IServiceResourcePage,
} from '@zerospin/system-worker/ServiceVersionRepo/types';
import { isNotNull, sql } from 'drizzle-orm';
import { isEqual, mapValues } from 'es-toolkit';

import { serviceVersionRepoDbConfig } from './serviceVersionRepoDbConfig.js';

const { branchImport, resourceChanges, materializationHead } =
  serviceVersionRepoDbConfig.schema;

export function readBranchImport(db: IDb): {
  acknowledged: boolean;
  cursor: IServiceResourceCursor | null;
  checkpoint: IServiceBranchCheckpoint | null;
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

/** Stage each page with its cursor. A unique field or foreign key may span pages. */
export function importBranchPage(
  db: IDb,
  models: IAnyModels,
  expectedCursor: IServiceResourceCursor | null,
  page: IServiceResourcePage,
) {
  db.transaction(tx => {
    const progress = readBranchImport(tx);
    if (
      progress.checkpoint !== null ||
      !isEqual(progress.cursor, expectedCursor)
    ) {
      return;
    }
    stageResourceChanges(tx, models, page.rows);
    const checkpoint = page.checkpoint;
    if (checkpoint !== null) installBranchResources(tx, models, checkpoint);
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

function stageResourceChanges(
  tx: ITx,
  models: IAnyModels,
  rows: IServiceResourcePage['rows'],
) {
  for (const row of rows) {
    const { modelName, resourceId, lastIndex, deleted } = row;
    const model = models[modelName];
    if (!model) throw makeZerospinError('service-branch-model-missing');
    let pendingResource = null;
    if (!row.deleted) {
      const encoded = makeEncodedRowFromResource(
        JSON.parse(row.resource),
        model,
      );
      if (encoded.id !== resourceId) {
        throw makeZerospinError('service-branch-resource-invalid');
      }
      // Store the SQLite column values for one set-based install per model.
      pendingResource = JSON.stringify(
        mapValues(encoded, value =>
          value instanceof Date ? value.getTime() : value,
        ),
      );
    }
    const change = { lastIndex, deleted, pendingResource };
    tx.insert(resourceChanges)
      .values({ modelName, resourceId, ...change })
      .onConflictDoUpdate({
        target: [resourceChanges.modelName, resourceChanges.resourceId],
        set: change,
      })
      .run();
  }
}

function installBranchResources(
  tx: ITx,
  models: IAnyModels,
  checkpoint: IServiceBranchCheckpoint,
) {
  tx.run(sql`PRAGMA defer_foreign_keys = ON`);
  for (const model of Object.values(models)) {
    const columns = Object.keys(model.table.shape);
    const names = columns.map(column => sql.identifier(column));
    const values = columns.map(
      column =>
        sql`json_extract(${resourceChanges.pendingResource}, ${'$.' + JSON.stringify(column)})`,
    );
    tx.run(sql`INSERT INTO ${model.drizzleSchema} (${sql.join(names, sql`, `)})
          SELECT ${sql.join(values, sql`, `)} FROM ${resourceChanges}
          WHERE ${resourceChanges.modelName} = ${model.modelName} AND ${resourceChanges.pendingResource} IS NOT NULL`);
  }
  tx.update(resourceChanges)
    .set({ pendingResource: null })
    .where(isNotNull(resourceChanges.pendingResource))
    .run();
  tx.insert(materializationHead)
    .values({
      singletonId: 1,
      serviceIndex: checkpoint.caughtUpThrough,
      dispositionChainHash: checkpoint.dispositionChainHash,
    })
    .run();
}
