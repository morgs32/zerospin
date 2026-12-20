import { makeZerospinError } from '@zerospin/error';
import { eq, getTableColumns, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import type { ITx } from '../drizzle/types.ts';
import type { ActorDeltaSchema } from '../models/ActorDeltaSchema.ts';
import type { IAnyModels } from '../models/types.ts';

import { makeEncodedRowFromResource } from './resourceEnvelope.ts';

/** Materialize selected resources with their caller's checkpoint transaction. */
export const applySelectedResourcesTx = Effect.fn('applySelectedResourcesTx')(
  function* (props: {
    tx: ITx;
    models: IAnyModels;
    delta: typeof ActorDeltaSchema.Type;
    replace?: boolean;
  }) {
    const { tx, models, delta, replace } = props;
    const resolveModel = (modelName: string) => {
      const model = models[modelName];
      if (model === undefined) {
        throw makeZerospinError('node-resource-model-invalid');
      }
      const id = getTableColumns(model.drizzleSchema).id;
      const idCodec = model.table.codec.fields.id;
      if (id === undefined || idCodec === undefined) {
        throw makeZerospinError('node-resource-model-invalid');
      }
      return { model, id, idCodec };
    };
    const deleted = delta.deleted.map(reference => {
      const resolved = resolveModel(reference.modelName);
      if (!Schema.is(Schema.toType(resolved.idCodec))(reference.id)) {
        throw makeZerospinError('node-resource-invalid');
      }
      return { ...resolved, resourceId: reference.id };
    });
    const upserted = delta.upserted.map(resource => {
      const resolved = resolveModel(resource.modelName);
      return {
        ...resolved,
        resourceId: resource.id,
        values: makeEncodedRowFromResource(resource, resolved.model),
      };
    });
    tx.run(sql`PRAGMA defer_foreign_keys = ON`);
    if (replace) {
      mapValues(models, model => tx.delete(model.drizzleSchema).run());
    } else {
      for (const { model, id, resourceId } of deleted) {
        tx.delete(model.drizzleSchema).where(eq(id, resourceId)).run();
      }
    }
    // Two rows can exchange a unique value, including membership in a partial
    // index. Only release keys whose value or membership actually changes.
    if (!replace && upserted.length > 1) {
      for (const [model, rows] of Map.groupBy(upserted, row => row.model)) {
        if (rows.length < 2) continue;
        const keys = new Set<string>();
        mapValues(model.table.shape, (field, column) => {
          if (field.unique) keys.add(String(column));
        });
        for (const index of model.indexes) {
          if (!index.unique) continue;
          for (const column of index.columns) keys.add(column);
          if (index.where) keys.add(index.where.column);
        }
        if (!keys.size) continue;
        for (const { id, resourceId, values } of rows) {
          const current: Record<string, unknown> | undefined = tx
            .select()
            .from(model.drizzleSchema)
            .where(eq(id, resourceId))
            .get();
          if (
            current &&
            [...keys].some(key => !isEqual(current[key], values[key]))
          ) {
            tx.delete(model.drizzleSchema).where(eq(id, resourceId)).run();
          }
        }
      }
    }
    for (const { model, id, resourceId, values } of upserted) {
      if (!replace) {
        // Keep parent keys in place. Removing one forces SQLite to search its children.
        const { id: _id, ...attributes } = values;
        const updated = tx
          .update(model.drizzleSchema)
          .set(attributes)
          .where(eq(id, resourceId))
          .returning({ id })
          .get();
        if (updated) continue;
      }
      tx.insert(model.drizzleSchema).values(values).run();
    }
  },
);
