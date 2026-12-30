import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';

import type { ActorDeltaSchema } from '../models/ActorDeltaSchema.ts';

import { makeEncodedRowFromResource } from './resourceEnvelope.ts';
import type { INodeSessionModels } from './types.ts';
import { uniqueKeyUpdates } from './uniqueKeyUpdates.ts';

/** Prove the complete selected delta before replacing any resource within the owning transaction. */
export async function applyNodeResourceDeltaTx(props: {
  db: SqliteRemoteDatabase;
  tables: Record<string, SQLiteTable>;
  sessionDefinition: INodeSessionModels;
  delta: typeof ActorDeltaSchema.Type;
}) {
  const { db, tables, sessionDefinition, delta } = props;
  const { models } = sessionDefinition;
  const resolveResourceModel = (modelName: string) => {
    const table = tables[modelName],
      model = models[modelName];
    if (table === undefined || model === undefined) {
      throw makeZerospinError('node-resource-model-invalid');
    }
    const id = getTableConfig(table).columns.find(
      column => column.name === 'id',
    );
    const idCodec = model.table.codec.fields.id;
    if (id === undefined || idCodec === undefined) {
      throw makeZerospinError('node-resource-model-invalid');
    }
    return { table, model, id, idCodec };
  };
  const deleted = delta.deleted.map(ref => {
    const row = resolveResourceModel(ref.modelName);
    if (!Schema.is(Schema.toType(row.idCodec))(ref.id)) {
      throw makeZerospinError('node-resource-invalid');
    }
    return { ...row, resourceId: ref.id };
  });
  const upserted = delta.upserted.map(resource => {
    const row = resolveResourceModel(resource.modelName);
    if (resource.version !== row.model.version) {
      throw makeZerospinError('node-resource-model-invalid');
    }
    return {
      ...row,
      resourceId: resource.id,
      values: makeEncodedRowFromResource(resource, row.model),
    };
  });
  for (const row of deleted) {
    await db.delete(row.table).where(eq(row.id, row.resourceId));
  }
  for (const { row, releasesKey } of uniqueKeyUpdates(
    upserted,
    sessionDefinition,
  )) {
    const { table, id, resourceId } = row;
    const current = await db
      .select()
      .from(table)
      .where(eq(id, resourceId))
      .get();
    if (current && releasesKey(current)) {
      await db.delete(table).where(eq(id, resourceId));
    }
  }
  for (const row of upserted) {
    // The conflict already proves the key matches. Leave its index entry in place.
    const { id: _id, ...attributes } = row.values;
    await db
      .insert(row.table)
      .values(row.values)
      .onConflictDoUpdate({ target: row.id, set: attributes });
  }
}
