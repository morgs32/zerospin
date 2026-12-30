import type { IDrizzleIndexConfig } from '@zerospin/shapes';
import { isEqual, mapValues } from 'es-toolkit';

import { isSubscribed, type IModelSources } from '../models/selectionModels.ts';
import type { IModel } from '../models/types.ts';

type IRow = Readonly<Record<string, unknown>>;
type IUniqueKey = Pick<IDrizzleIndexConfig, 'columns' | 'where'>;

/** A partial index owns a value only while the row qualifies. SQLite permits repeated NULLs. */
function ownsKey(row: IRow, key: IUniqueKey) {
  const { columns, where } = key;
  if (
    where &&
    (row[where.column] === null) !== (where.condition === 'isNull')
  ) {
    return false;
  }
  return columns.every(column => row[column] !== null);
}

/*
 * SQLite checks uniqueness at each write. A delta can put a claimant before
 * the old holder, so both materializers release changing keys before upserting.
 * Single-row changes and models without unique keys need no reads.
 */
export function* uniqueKeyUpdates<ROW extends { model: IModel; values: IRow }>(
  upserted: readonly ROW[],
  sources: IModelSources,
) {
  if (upserted.length < 2) return;
  for (const [model, rows] of Map.groupBy(upserted, row => row.model)) {
    if (rows.length < 2 || isSubscribed(sources, model.modelName)) continue;
    const keys: IUniqueKey[] = model.indexes.filter(index => index.unique);
    mapValues(model.table.shape, (field, column) => {
      if (field.unique) keys.push({ columns: [String(column)] });
    });
    if (!keys.length) continue;
    for (const row of rows) {
      yield {
        row,
        releasesKey(current: IRow) {
          return keys.some(
            key =>
              ownsKey(current, key) &&
              (!ownsKey(row.values, key) ||
                key.columns.some(
                  column => !isEqual(current[column], row.values[column]),
                )),
          );
        },
      };
    }
  }
}
