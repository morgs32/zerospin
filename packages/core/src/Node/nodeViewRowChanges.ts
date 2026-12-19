import * as Effect from 'effect/Effect';

import { rowChanges } from '../drizzle/rowChanges.ts';
import type { ITx } from '../drizzle/types.ts';
import { makeSelectedResourceDelta } from '../models/reads/makeSelectedResourceDelta.ts';
import type { IAnyModels, IModel } from '../models/types.ts';

function readResources(tx: ITx, model: IModel) {
  return tx
    .select()
    .from(model.drizzleSchema)
    .all()
    .map(row => ({
      ...row,
      modelName: model.modelName,
      version: model.version,
    }));
}

export function captureNodeViewTx(tx: ITx, models: IAnyModels) {
  return Object.values(models).map(model => ({
    model,
    before: readResources(tx, model),
  }));
}

/** Replace replay writes with the difference between the two visible views. */
export const replaceNodeViewRowChangesTx = Effect.fn(
  'replaceNodeViewRowChangesTx',
)(function* (props: {
  tx: ITx;
  previous: ReturnType<typeof captureNodeViewTx>;
}) {
  const { tx, previous } = props;
  const changes = rowChanges(tx);
  if (!changes) return;
  changes.replacedTables = new Set(
    previous.map(({ model }) => model.modelName),
  );
  for (const { model, before } of previous) {
    const { upserted, deleted } = makeSelectedResourceDelta({
      before,
      after: readResources(tx, model),
    });
    // Even an unchanged model needs an entry to suppress SQLite's table fallback.
    changes.set(model.modelName, []);
    if (!upserted.length && !deleted.length) continue;
    const prior = new Map(before.map(row => [row.id, row]));
    for (const row of upserted) {
      const old = prior.get(row.id);
      const after = yield* model.table.decodeRow(row);
      changes.append(
        model.modelName,
        old === undefined
          ? { after }
          : { before: yield* model.table.decodeRow(old), after },
      );
    }
    for (const { id } of deleted) {
      changes.append(model.modelName, {
        before: yield* model.table.decodeRow(prior.get(id)),
      });
    }
  }
});
