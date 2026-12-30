import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Effect from 'effect/Effect';

import { sqliteEffect } from '../drizzle/sqliteEffect.ts';
import type { IDbConfig, ITx } from '../drizzle/types.ts';
import type { IInferPropertiesTable, IModel } from '../models/types.ts';

import type { IOperationName } from './types.ts';

export const getResourceRow = Effect.fn('getResourceRow')(function* <
  CONFIG extends IDbConfig,
>(props: {
  tx: ITx<CONFIG> | SqliteRemoteDatabase;
  model: IModel;
  operationName: Exclude<IOperationName, 'create'>;
  resourceId: string;
  table: IModel['drizzleSchema'] | IInferPropertiesTable<IModel>;
}) {
  const { model, operationName, resourceId, tx, table } = props;
  const id = table.id;
  if (id === undefined) {
    throw new Error('Resource schema requires an id column');
  }
  const row = yield* sqliteEffect(() =>
    tx.select().from(table).where(eq(id, resourceId)).get(),
  );
  if (row === undefined) {
    return yield* operationRowNotFound({
      modelName: model.modelName,
      resourceId,
      operationName,
    });
  }
  if (!('updatedAt' in row) || !(row.updatedAt instanceof Date)) {
    return yield* Effect.fail(
      makeZerospinError({
        code: 'operation-row-invalid-updated-at',
        message: `Cannot apply ${operationName} operation on row "${resourceId}" without updatedAt`,
        extra: { modelName: model.modelName, resourceId },
      }),
    );
  }

  const decoded = yield* model.table.decodeRow(row).pipe(
    mapParseError({
      code: 'operation-stored-row-invalid',
      prefix: `Invalid stored resource "${model.modelName}.${resourceId}"`,
    }),
  );
  const resourceRow: Record<string, unknown> & { readonly updatedAt: Date } = {
    ...decoded,
    modelName: model.modelName,
    version: model.version,
    updatedAt: row.updatedAt,
  };
  // The preimage serves both decoded reads and byte-preserving undo.
  return { resourceRow, encodedRow: row };
});

export function operationRowNotFound(props: {
  modelName: string;
  resourceId: string;
  operationName: IOperationName;
}) {
  const { modelName, resourceId, operationName } = props;
  return makeZerospinError({
    code: 'operation-row-not-found',
    message: `Cannot apply ${operationName} operation on missing row "${resourceId}"`,
    extra: { modelName, resourceId },
  });
}
