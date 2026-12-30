import {
  decodeAggregateSelectionKey,
  type subscriptionSource,
} from '../selectionModels.ts';
import type { IModel } from '../types.ts';

export type IReadRow<MODEL, ROW> = typeof subscriptionSource extends keyof MODEL
  ? NonNullable<MODEL[typeof subscriptionSource]> extends {
      aggregate: infer SOURCE extends IModel;
    }
    ? {
        aggregateId: string;
        resource: ROW & {
          modelName: SOURCE['modelName'];
          version: SOURCE['version'];
        };
      }
    : ROW
  : ROW;

/** The physical key stays inside the consuming table and the Actor transport.
 * Both a connected Session and a Service query expose the original resource. */
export function aggregateSelectionResult(
  model: IModel | undefined,
  rows: unknown,
  projected: boolean,
) {
  if (model === undefined || rows === undefined) return rows;
  const { modelName, version } = model;
  const read = (row: unknown) => {
    if (projected && row && typeof row === 'object' && !('id' in row)) {
      return row;
    }
    if (
      !row ||
      typeof row !== 'object' ||
      !('id' in row) ||
      typeof row.id !== 'string'
    ) {
      throw new Error('Missing Aggregate selection key');
    }
    const { aggregateId, id } = decodeAggregateSelectionKey(model, row.id);
    if (projected) return { ...row, id };
    return { aggregateId, resource: { ...row, id, modelName, version } };
  };
  return Array.isArray(rows) ? rows.map(read) : read(rows);
}
