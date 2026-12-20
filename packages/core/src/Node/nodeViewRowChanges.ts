import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, omit } from 'es-toolkit';

import type { IActorDelta } from '../aggregateSession/types.ts';
import { rowChanges, type IRowChange } from '../drizzle/rowChanges.ts';
import type { ITx } from '../drizzle/types.ts';
import { applyInverseOperationTx } from '../models/applyInverseOperationTx.ts';
import {
  InverseOperationSchema,
  type IInverseOperation,
} from '../models/InverseOperationSchema.ts';
import type {
  IAnyModels,
  IEncodedResourceShape,
  IModel,
} from '../models/types.ts';

import { applySelectedResourcesTx } from './applySelectedResourcesTx.ts';

type IBefore = Map<IModel, Map<string, IRowChange['before']>>;

function readRow(tx: ITx, model: IModel, id: string) {
  const table = model.drizzleSchema;
  const row = tx.select().from(table).where(eq(table.id, id)).get();
  return row === undefined
    ? Effect.succeed(undefined)
    : model.table.decodeRow(row);
}

/** Capture the visible rows before undo. A snapshot replaces the entire overlay directly. */
export const applyNodeViewResourcesTx = Effect.fn('applyNodeViewResourcesTx')(
  function* (props: {
    tx: ITx;
    models: IAnyModels;
    delivery:
      | { _tag: 'Snapshot'; resources: readonly IEncodedResourceShape[] }
      | { _tag: 'Delta'; delta: IActorDelta };
    rows: readonly { inverseOperations: string | null }[];
  }) {
    const { tx, models, delivery, rows } = props;
    const before: IBefore = new Map();
    const inverses: IInverseOperation[] = [];
    const delta =
      delivery._tag === 'Snapshot'
        ? { upserted: delivery.resources, deleted: [] }
        : delivery.delta;
    if (delivery._tag === 'Snapshot') {
      for (const model of Object.values(models)) {
        const prior = new Map<string, IRowChange['before']>();
        for (const row of tx.select().from(model.drizzleSchema).all()) {
          prior.set(row.id, yield* model.table.decodeRow(row));
        }
        before.set(model, prior);
      }
    } else {
      for (const row of rows) {
        if (row.inverseOperations === null) continue;
        const operations = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Array(InverseOperationSchema)),
        )(row.inverseOperations).pipe(
          mapParseError({
            code: 'invalid-inverse-operation',
            prefix: 'Invalid Session inverses',
          }),
        );
        for (const operation of operations) inverses.push(operation);
      }
    }
    for (const ref of [
      ...delta.upserted,
      ...delta.deleted,
      ...inverses.map(operation => ({
        modelName: operation.modelName,
        id: operation.resourceId,
      })),
    ]) {
      const model = models[ref.modelName];
      if (!model) {
        return yield* makeZerospinError('node-resource-model-invalid');
      }
      const id = ref.id;
      const prior =
        before.get(model) ?? new Map<string, IRowChange['before']>();
      if (!prior.has(id)) {
        prior.set(
          id,
          delivery._tag === 'Snapshot'
            ? undefined
            : yield* readRow(tx, model, id),
        );
      }
      before.set(model, prior);
    }
    // Both Session order and operation order reverse when restoring the Node base.
    for (const operation of inverses.reverse()) {
      yield* applyInverseOperationTx({
        tx,
        operation,
        model: models[operation.modelName]!,
      });
    }
    yield* applySelectedResourcesTx({
      tx,
      models,
      delta,
      replace: delivery._tag === 'Snapshot',
    });
    return before;
  },
);

/** Replay can choose new rows. The first successful operation recorded their original values. */
export const replaceNodeViewRowChangesTx = Effect.fn(
  'replaceNodeViewRowChangesTx',
)(function* (props: { tx: ITx; models: IAnyModels; before: IBefore }) {
  const { tx, models, before } = props;
  const changes = rowChanges(tx);
  if (!changes) return;
  for (const [name, operations] of changes) {
    const model = models[name];
    if (!model) continue;
    const prior = before.get(model) ?? new Map<string, IRowChange['before']>();
    for (const operation of operations) {
      const id = (operation.before ?? operation.after)?.id;
      if (typeof id !== 'string') {
        return yield* makeZerospinError('node-resource-invalid');
      }
      if (!prior.has(id)) {
        const row = operation.before;
        prior.set(id, row && omit(row, ['modelName', 'version']));
      }
    }
    before.set(model, prior);
  }
  const replaced = new Set<string>();
  changes.replacedTables = replaced;
  for (const [model, prior] of before) {
    const name = model.modelName;
    // Even an empty net change must suppress SQLite's table-wide fallback.
    replaced.add(name);
    changes.set(name, []);
    for (const [id, original] of prior) {
      const after = yield* readRow(tx, model, id);
      if (original === undefined) {
        if (after) changes.append(name, { after });
      } else if (!after) {
        changes.append(name, { before: original });
      } else if (!isEqual(original, after)) {
        changes.append(name, { before: original, after });
      }
    }
  }
});
